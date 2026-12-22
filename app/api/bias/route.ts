import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import Parser from "rss-parser";
import { Redis } from "@upstash/redis";

const parser = new Parser();

const redisUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const redisToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

const redis =
  redisUrl && redisToken
    ? new Redis({ url: redisUrl, token: redisToken })
    : null;

const SYMBOLS = [
  "NQ=F",
  "ES=F",
  "^TNX",
  "DX-Y.NYB",
  "^VIX",
  "SMH",
  "CL=F",
  "NVDA",
  "AAPL",
  "MSFT",
];

const YAHOO_HOSTS = [
  "https://query1.finance.yahoo.com",
  "https://query2.finance.yahoo.com",
];

const RSS_FEEDS = [
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910",
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000114",
  "https://feeds.marketwatch.com/marketwatch/topstories/",
];

const DEFAULT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];

const KNOWN_MACRO_EVENTS: Record<string, string[]> = {
  "2026-12-09": [
    "20:00 PL (14:00 ET) — FOMC / Decyzja Fed ws. stóp procentowych",
  ],
  "2026-12-10": ["14:30 PL (08:30 ET) — Initial Jobless Claims"],
};

const NY_TZ = "America/New_York";
const WARSAW_TZ = "Europe/Warsaw";

type TrendData = {
  regime:
    | "STRONG UPTREND"
    | "UPTREND"
    | "RANGE / MIXED"
    | "DOWNTREND"
    | "STRONG DOWNTREND";
  currentPrice: number | null;
  ema20: number | null;
  sma50: number | null;
  sma200: number | null;
  aboveEma20: boolean | null;
  aboveSma50: boolean | null;
  aboveSma200: boolean | null;
  rsi14: number | null;
  change5d: number | null;
  change20d: number | null;
  pdh: number | null;
  pdl: number | null;
  pdc: number | null;
  vsPrevDay: "ABOVE_PDH" | "BELOW_PDL" | "INSIDE_RANGE" | "UNKNOWN";
  esChange5d: number | null;
  nqVsEs5d: number | null;
};

type NullableTrend = TrendData | null;

type SessionOutcome = {
  actualDirection: "UP" | "DOWN" | "FLAT";
  changePercent: number;
  isHit: boolean | null;
  open0930?: number | null;
  close1600?: number | null;
};

type NullableOutcome = SessionOutcome | null;

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: WARSAW_TZ,
  });
}

function getHourInZone(date: Date, timeZone: string): number {
  const hourStr = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    hour12: false,
  }).format(date);
  return Number(hourStr);
}

function getNyTimeHHMM(tsSec: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: NY_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(tsSec * 1000));
}

function getOffsetHoursForZone(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour === "24" ? "0" : map.hour),
    Number(map.minute),
    Number(map.second)
  );
  return (asUtc - date.getTime()) / (60 * 60 * 1000);
}

function getPreNy0900TimestampUtc(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const guessUtc = new Date(Date.UTC(y, m - 1, d, 14, 0, 0));
  const offsetHours = getOffsetHoursForZone(guessUtc, NY_TZ);
  const targetUtcMs = Date.UTC(y, m - 1, d, 9 - offsetHours, 0, 0);
  return Math.floor(targetUtcMs / 1000);
}

function formatPreNyLabelPL(dateKey: string): string {
  const tsSec = getPreNy0900TimestampUtc(dateKey);
  return new Intl.DateTimeFormat("pl-PL", {
    timeZone: WARSAW_TZ,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(tsSec * 1000));
}

function isAfterPreNyWindow(dateKey: string): boolean {
  const nowSec = Math.floor(Date.now() / 1000);
  return nowSec >= getPreNy0900TimestampUtc(dateKey);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanJsonText(raw: string): string {
  return raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function mergeMarketEvents(targetKey: string, existingEvents: any) {
  const knownEvents = KNOWN_MACRO_EVENTS[targetKey] || [];
  const existingNews: string[] = Array.isArray(existingEvents?.majorNews)
    ? existingEvents.majorNews
    : [];
  const mergedNews = Array.from(new Set([...knownEvents, ...existingNews]));

  return {
    isBankHoliday: existingEvents?.isBankHoliday ?? false,
    sessionClosePL: existingEvents?.sessionClosePL || "23:00 (Standardowo)",
    majorNews: mergedNews,
    tradingNote:
      existingEvents?.tradingNote ||
      "Brak szczególnych ostrzeżeń kalendarzowych.",
  };
}

async function fetchYahooJson(pathAndQuery: string): Promise<any | null> {
  for (const host of YAHOO_HOSTS) {
    try {
      const res = await fetch(host + pathAndQuery, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      if (json?.chart?.result?.[0]) {
        return json;
      }
    } catch {
      // Próbuj kolejny host
    }
  }
  return null;
}

/**
 * Liczy wynik WYŁĄCZNIE dla sesji NY: 09:30 NY (open) -> 16:00 NY (close).
 * Najpierw próbuje świece 30m, a jeśli ich brakuje — fallback na 1h.
 */
async function evaluateSessionOutcome(
  dateKey: string,
  biasDirection: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE"
): Promise<NullableOutcome> {
  const startSec = getPreNy0900TimestampUtc(dateKey) - 60 * 60;
  const endSec = getPreNy0900TimestampUtc(dateKey) + 12 * 60 * 60;

  const intervals: ("30m" | "1h")[] = ["30m", "1h"];

  for (const interval of intervals) {
    try {
      const json = await fetchYahooJson(
        "/v8/finance/chart/" +
          encodeURIComponent("NQ=F") +
          "?interval=" +
          interval +
          "&period1=" +
          startSec +
          "&period2=" +
          endSec
      );
      const r = json?.chart?.result?.[0];
      if (!r) continue;

      const ts: number[] = r?.timestamp || [];
      const quote = r?.indicators?.quote?.[0] || {};
      const opens: (number | null)[] = quote.open || [];
      const closes: (number | null)[] = quote.close || [];

      let open0930: number | null = null;
      let close1600: number | null = null;

      for (let i = 0; i < ts.length; i++) {
        const dateStr = new Date(ts[i] * 1000).toLocaleDateString("sv-SE", {
          timeZone: NY_TZ,
        });
        if (dateStr !== dateKey) continue;

        const hhmm = getNyTimeHHMM(ts[i]);
        const o = opens[i];
        const c = closes[i];

        if (interval === "30m") {
          if (hhmm === "09:30" && typeof o === "number" && o > 0) {
            open0930 = Number(o.toFixed(2));
          }
          if (hhmm === "15:30" && typeof c === "number" && c > 0) {
            close1600 = Number(c.toFixed(2));
          }
          if (
            hhmm === "16:00" &&
            close1600 === null &&
            typeof o === "number" &&
            o > 0
          ) {
            close1600 = Number(o.toFixed(2));
          }
        } else {
          // Fallback 1h: najbliższe 09:00/09:30 i 15:00/16:00 NY
          if (
            (hhmm === "09:30" || hhmm === "09:00") &&
            open0930 === null &&
            typeof o === "number" &&
            o > 0
          ) {
            open0930 = Number(o.toFixed(2));
          }
          if (
            (hhmm === "15:00" || hhmm === "15:30") &&
            typeof c === "number" &&
            c > 0
          ) {
            close1600 = Number(c.toFixed(2));
          }
          if (
            hhmm === "16:00" &&
            close1600 === null &&
            typeof o === "number" &&
            o > 0
          ) {
            close1600 = Number(o.toFixed(2));
          }
        }
      }

      if (open0930 !== null && close1600 !== null && open0930 > 0) {
        const changePercent = Number(
          (((close1600 - open0930) / open0930) * 100).toFixed(2)
        );
        const actualDirection: SessionOutcome["actualDirection"] =
          close1600 > open0930 ? "UP" : close1600 < open0930 ? "DOWN" : "FLAT";

        let isHit: boolean | null = null;
        if (biasDirection === "BULLISH") {
          isHit = close1600 > open0930;
        } else if (biasDirection === "BEARISH") {
          isHit = close1600 < open0930;
        }

        return {
          actualDirection,
          changePercent,
          isHit,
          open0930,
          close1600,
        };
      }
    } catch {
      // Próbuj kolejny interwał
    }
  }

  return null;
}

function calcSMA(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(values.length - period);
  const sum = slice.reduce((a, b) => a + b, 0);
  return Number((sum / period).toFixed(2));
}

function calcEMA(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return Number(ema.toFixed(2));
}

function calcRSI(values: number[], period = 14): number | null {
  if (values.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

function calcPctChange(values: number[], daysBack: number): number | null {
  if (values.length <= daysBack) return null;
  const latest = values[values.length - 1];
  const prev = values[values.length - 1 - daysBack];
  if (!prev) return null;
  return Number((((latest - prev) / prev) * 100).toFixed(2));
}

async function fetchDailyHistory(
  symbol: string,
  targetDate: string,
  isHistorical: boolean
) {
  const endSec = isHistorical
    ? getPreNy0900TimestampUtc(targetDate)
    : Math.floor(Date.now() / 1000);
  const startSec = endSec - 320 * 24 * 60 * 60;

  const json = await fetchYahooJson(
    "/v8/finance/chart/" +
      encodeURIComponent(symbol) +
      "?interval=1d&period1=" +
      startSec +
      "&period2=" +
      endSec
  );
  const r = json?.chart?.result?.[0];
  if (!r) return null;

  const ts: number[] = r?.timestamp || [];
  const quote = r?.indicators?.quote?.[0] || {};
  const closes: (number | null)[] = quote.close || [];
  const highs: (number | null)[] = quote.high || [];
  const lows: (number | null)[] = quote.low || [];

  const rows: {
    ts: number;
    dateStr: string;
    close: number;
    high: number;
    low: number;
  }[] = [];

  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    const h = highs[i];
    const l = lows[i];
    if (
      typeof c === "number" &&
      typeof h === "number" &&
      typeof l === "number"
    ) {
      const dateStr = new Date(ts[i] * 1000).toLocaleDateString("sv-SE", {
        timeZone: NY_TZ,
      });
      if (isHistorical && dateStr >= targetDate) continue;
      rows.push({ ts: ts[i], dateStr, close: c, high: h, low: l });
    }
  }
  return rows;
}

async function getTrendContext(
  targetDate: string,
  isHistorical: boolean,
  liveNqPrice: number | null
): Promise<NullableTrend> {
  try {
    const [nqRows, esRows] = await Promise.all([
      fetchDailyHistory("NQ=F", targetDate, isHistorical),
      fetchDailyHistory("ES=F", targetDate, isHistorical),
    ]);

    if (!nqRows || nqRows.length < 25) return null;

    const nqCloses = nqRows.map((r) => r.close);
    const esCloses = esRows ? esRows.map((r) => r.close) : [];

    const currentPrice = Number(
      (
        (!isHistorical && liveNqPrice !== null
          ? liveNqPrice
          : nqCloses[nqCloses.length - 1]) || 0
      ).toFixed(2)
    );

    const ema20 = calcEMA(nqCloses, 20);
    const sma50 = calcSMA(nqCloses, 50);
    const sma200 = calcSMA(nqCloses, 200);
    const rsi14 = calcRSI(nqCloses, 14);
    const change5d = calcPctChange(nqCloses, 5);
    const change20d = calcPctChange(nqCloses, 20);
    const esChange5d = esCloses.length > 5 ? calcPctChange(esCloses, 5) : null;
    const nqVsEs5d =
      change5d !== null && esChange5d !== null
        ? Number((change5d - esChange5d).toFixed(2))
        : null;

    const lastRow = nqRows[nqRows.length - 1];
    const prevRow =
      !isHistorical && lastRow.dateStr === targetDate && nqRows.length >= 2
        ? nqRows[nqRows.length - 2]
        : lastRow;

    const pdh = prevRow ? Number(prevRow.high.toFixed(2)) : null;
    const pdl = prevRow ? Number(prevRow.low.toFixed(2)) : null;
    const pdc = prevRow ? Number(prevRow.close.toFixed(2)) : null;

    let vsPrevDay: TrendData["vsPrevDay"] = "UNKNOWN";
    if (pdh !== null && pdl !== null) {
      if (currentPrice > pdh) vsPrevDay = "ABOVE_PDH";
      else if (currentPrice < pdl) vsPrevDay = "BELOW_PDL";
      else vsPrevDay = "INSIDE_RANGE";
    }

    const aboveEma20 = ema20 !== null ? currentPrice > ema20 : null;
    const aboveSma50 = sma50 !== null ? currentPrice > sma50 : null;
    const aboveSma200 = sma200 !== null ? currentPrice > sma200 : null;

    let score = 0;
    if (aboveEma20 === true) score += 1;
    else if (aboveEma20 === false) score -= 1;
    if (aboveSma50 === true) score += 1;
    else if (aboveSma50 === false) score -= 1;
    if (aboveSma200 === true) score += 1;
    else if (aboveSma200 === false) score -= 1;

    let regime: TrendData["regime"] = "RANGE / MIXED";
    if (score >= 3) regime = "STRONG UPTREND";
    else if (score >= 1) regime = "UPTREND";
    else if (score <= -3) regime = "STRONG DOWNTREND";
    else if (score <= -1) regime = "DOWNTREND";

    return {
      regime,
      currentPrice,
      ema20,
      sma50,
      sma200,
      aboveEma20,
      aboveSma50,
      aboveSma200,
      rsi14,
      change5d,
      change20d,
      pdh,
      pdl,
      pdc,
      vsPrevDay,
      esChange5d,
      nqVsEs5d,
    };
  } catch {
    return null;
  }
}

async function generateWithFallback(
  ai: GoogleGenAI,
  prompt: string,
  schema: any
): Promise<{ text: string; modelUsed: string }> {
  let lastError: any = null;

  for (const modelName of DEFAULT_MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: schema,
          },
        });
        if (response.text) {
          return { text: cleanJsonText(response.text), modelUsed: modelName };
        }
        throw new Error(`Model ${modelName} zwrócił pustą odpowiedź.`);
      } catch (err: any) {
        lastError = err;
        const msg = String(err?.message || "");
        const isNotFound =
          msg.includes("404") ||
          msg.includes("NOT_FOUND") ||
          msg.includes("not found");
        if (isNotFound) break;
        const isTransient =
          msg.includes("503") ||
          msg.includes("UNAVAILABLE") ||
          msg.includes("high demand") ||
          msg.includes("429");
        if (!isTransient) break;
        await sleep(attempt * 900 + Math.floor(Math.random() * 350));
      }
    }
  }

  throw lastError || new Error("Żaden model AI z listy nie był dostępny.");
}

async function getMarketSnapshots(targetDate?: string) {
  const results = await Promise.all(
    SYMBOLS.map(async (symbol) => {
      try {
        if (targetDate) {
          const targetPreNy = getPreNy0900TimestampUtc(targetDate);
          const period1 = targetPreNy - 3 * 24 * 60 * 60;
          const period2 = targetPreNy + 6 * 60 * 60;
          const json = await fetchYahooJson(
            "/v8/finance/chart/" +
              encodeURIComponent(symbol) +
              "?interval=1h&period1=" +
              period1 +
              "&period2=" +
              period2
          );
          const r = json?.chart?.result?.[0];
          const ts: number[] = r?.timestamp || [];
          const closes: (number | null)[] =
            r?.indicators?.quote?.[0]?.close || [];

          let bestIdx = -1;
          let bestDiff = Infinity;
          ts.forEach((t, i) => {
            if (typeof closes[i] === "number" && t <= targetPreNy + 1800) {
              const diff = Math.abs(t - targetPreNy);
              if (diff < bestDiff) {
                bestDiff = diff;
                bestIdx = i;
              }
            }
          });

          if (bestIdx >= 0) {
            const price = Number((closes[bestIdx] as number).toFixed(2));
            const prevIdx = Math.max(0, bestIdx - 24);
            const prev = closes[prevIdx];
            const changePercent =
              typeof prev === "number" && prev
                ? Number((((price - prev) / prev) * 100).toFixed(2))
                : null;
            return { symbol, price, changePercent };
          }
          return { symbol, price: null, changePercent: null };
        }

        const json = await fetchYahooJson(
          "/v8/finance/chart/" +
            encodeURIComponent(symbol) +
            "?interval=1d&range=2d"
        );
        const meta = json?.chart?.result?.[0]?.meta;
        const price = meta?.regularMarketPrice ?? null;
        const prevClose =
          meta?.chartPreviousClose ?? meta?.previousClose ?? null;
        const changePercent =
          price !== null && prevClose
            ? Number((((price - prevClose) / prevClose) * 100).toFixed(2))
            : null;
        return { symbol, price, changePercent };
      } catch {
        return { symbol, price: null, changePercent: null };
      }
    })
  );
  return results;
}

async function getHeadlines() {
  const headlines: string[] = [];

  await Promise.all(
    RSS_FEEDS.map(async (url) => {
      try {
        const feed = await parser.parseURL(url);
        for (const item of (feed.items || []).slice(0, 8)) {
          if (item.title) {
            headlines.push((feed.title || "RSS") + ": " + item.title);
          }
        }
      } catch {
        // Ignoruj pojedynczy niedostępny feed
      }
    })
  );

  return headlines.slice(0, 24);
}

async function settlePastOutcomes() {
  const map: Record<string, NullableOutcome> = {};
  if (!redis) return map;

  const todayKey = getTodayKey();
  const dates = ((await redis.smembers("nq_bias_dates")) || []) as string[];
  const recentDates = dates.sort().reverse().slice(0, 120);

  for (const d of recentDates) {
    if (d > todayKey) continue;
    try {
      const item: any = await redis.get("nq_bias:" + d);
      if (!item) continue;
      let outcome: NullableOutcome = item.outcome ?? null;
      if (!outcome || typeof outcome.open0930 !== "number") {
        outcome = await evaluateSessionOutcome(d, item.direction);
        if (outcome) {
          await redis.set("nq_bias:" + d, { ...item, outcome });
        }
      }
      map[d] = outcome;
    } catch {
      // Ignoruj pojedynczy wpis
    }
  }
  return map;
}

async function getCalendarSummaries() {
  const map: Record<
    string,
    {
      direction: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE";
      bullishPercent: number;
      bearishPercent: number;
      confidencePercent: number;
      source?: string;
      outcome?: NullableOutcome;
    }
  > = {};

  if (!redis) return map;

  const todayKey = getTodayKey();
  const dates = ((await redis.smembers("nq_bias_dates")) || []) as string[];
  const recentDates = dates.sort().reverse().slice(0, 120);

  await Promise.all(
    recentDates.map(async (d) => {
      try {
        const item: any = await redis.get("nq_bias:" + d);
        if (item) {
          let outcome: NullableOutcome = item.outcome ?? null;
          if (d < todayKey && (!outcome || typeof outcome.open0930 !== "number")) {
            outcome = await evaluateSessionOutcome(d, item.direction);
            if (outcome) {
              await redis.set("nq_bias:" + d, { ...item, outcome });
            }
          }
          map[d] = {
            direction: item.direction,
            bullishPercent: item.bullishPercent,
            bearishPercent: item.bearishPercent,
            confidencePercent: item.confidencePercent,
            source: item.source,
            outcome,
          };
        }
      } catch {
        // Ignoruj pojedynczy wpis
      }
    })
  );

  return map;
}

export async function GET(req: NextRequest) {
  try {
    const mode = req.nextUrl.searchParams.get("mode");
    const isCron = req.nextUrl.searchParams.get("cron") === "1";

    if (isCron) {
      const cronSecret = process.env.CRON_SECRET;
      if (cronSecret) {
        const auth = req.headers.get("authorization");
        if (auth !== `Bearer ${cronSecret}`) {
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
      }

      if (mode === "settle") {
        const hourNY = getHourInZone(new Date(), NY_TZ);
        if (hourNY !== 18) {
          return NextResponse.json({
            skipped: true,
            reason: `Settle czeka na 18:00 NY (obecnie ${hourNY}:xx NY).`,
          });
        }
        const settled = await settlePastOutcomes();
        return NextResponse.json({ settled: true, outcomes: settled });
      }

      const hourNY = getHourInZone(new Date(), NY_TZ);
      if (hourNY !== 9) {
        return NextResponse.json({
          skipped: true,
          reason: `W Nowym Jorku jest godzina ${hourNY}:xx (czeka na 09:xx).`,
        });
      }
    }

    if (mode === "calendar") {
      const calendar = await getCalendarSummaries();
      return NextResponse.json({ calendar });
    }

    const requestedDate = req.nextUrl.searchParams.get("date");
    if (requestedDate && !isValidDateKey(requestedDate)) {
      return NextResponse.json(
        { error: "Nieprawidłowy format daty. Użyj YYYY-MM-DD." },
        { status: 400 }
      );
    }

    const todayKey = getTodayKey();
    const targetKey = requestedDate || todayKey;
    const isHistorical = targetKey < todayKey;
    const preNyTimePL = formatPreNyLabelPL(targetKey);
    const afterPreNy = isAfterPreNyWindow(targetKey);
    const includeCalendar = req.nextUrl.searchParams.get("calendar") === "1";

    const existingOfficial: any = redis
      ? await redis.get("nq_bias:" + targetKey)
      : null;

    if (!isCron && existingOfficial) {
      let outcome: NullableOutcome = existingOfficial.outcome ?? null;
      if (
        isHistorical &&
        redis &&
        (!outcome || typeof outcome.open0930 !== "number")
      ) {
        outcome = await evaluateSessionOutcome(
          targetKey,
          existingOfficial.direction
        );
        if (outcome) {
          await redis.set("nq_bias:" + targetKey, {
            ...existingOfficial,
            outcome,
          });
        }
      }

      const marketEvents = mergeMarketEvents(
        targetKey,
        existingOfficial.marketEvents
      );
      const calendar = includeCalendar ? await getCalendarSummaries() : undefined;
      return NextResponse.json({
        ...existingOfficial,
        marketEvents,
        outcome,
        dateKey: targetKey,
        preNyTimePL: existingOfficial.preNyTimePL || preNyTimePL,
        lockedAfter1500: true,
        redisSaved: true,
        redisError: null,
        ...(calendar ? { calendar } : {}),
      });
    }

    if (isCron && existingOfficial) {
      return NextResponse.json({
        skipped: true,
        reason: `Wpis oficjalny dla ${targetKey} już istnieje.`,
      });
    }

    if (!isCron && !isHistorical && !afterPreNy && redis) {
      const hourlyPreview: any = await redis.get(
        "nq_bias_hourly_preview:" + targetKey
      );
      if (hourlyPreview) {
        const marketEvents = mergeMarketEvents(
          targetKey,
          hourlyPreview.marketEvents
        );
        const calendar = includeCalendar ? await getCalendarSummaries() : undefined;
        return NextResponse.json({
          ...hourlyPreview,
          marketEvents,
          dateKey: targetKey,
          preNyTimePL,
          lockedAfter1500: false,
          redisSaved: true,
          redisError: null,
          ...(calendar ? { calendar } : {}),
        });
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "Brak zmiennej środowiskowej GEMINI_API_KEY na serwerze." },
        { status: 500 }
      );
    }

    const [markets, headlines] = await Promise.all([
      getMarketSnapshots(isHistorical ? targetKey : undefined),
      isHistorical ? Promise.resolve([]) : getHeadlines(),
    ]);

    const liveNqPrice =
      markets.find((m) => m.symbol === "NQ=F")?.price ?? null;
    const trend = await getTrendContext(targetKey, isHistorical, liveNqPrice);

    const ai = new GoogleGenAI({ apiKey });

    const knownEventsForPrompt = KNOWN_MACRO_EVENTS[targetKey] || [];
    const headlinesText = isHistorical
      ? `- Analiza historyczna dla daty ${targetKey} na moment 09:00 czasu NY (ok. ${preNyTimePL} czasu PL, 30 min przed otwarciem sesji NY 09:30-16:00). Brak archiwalnych RSS. NIE używaj wiedzy o tym, jak zamknął się ten dzień ani co wydarzyło się później.`
      : headlines.length
      ? headlines.map((h) => "- " + h).join("\n")
      : "- Brak nagłówków RSS (bazuj na korelacjach i trendzie)";

    const prompt = [
      "Jesteś analitykiem makroekonomicznym i rynkowym specjalizującym się WYŁĄCZNIE w Nasdaq 100 (NQ).",
      `Oceń GŁÓWNY bias dla SESJI NOWOJORSKIEJ (09:30-16:00 NY) na dzień ${targetKey} na moment 09:00 NY (ok. ${preNyTimePL} PL).`,
      "",
      "Dane rynkowe (Yahoo Finance, w tym SMH półprzewodniki i CL=F ropa):",
      JSON.stringify(markets, null, 2),
      "",
      "Trend i Struktura D1 (NQ=F oraz siła relatywna vs ES=F):",
      trend ? JSON.stringify(trend, null, 2) : "Brak danych trendu.",
      "",
      "Nagłówki / Kontekst (uwzględniaj też politykę, cła, regulacje AI oraz ewentualne wpisy/wystąpienia Donalda Trumpa jako katalizator zmienności, nie jako jedyny fundament):",
      headlinesText,
      "",
      "Znane wydarzenia makro dla tej daty (MUSISZ umieścić je w marketEvents.majorNews, jeśli lista nie jest pusta):",
      knownEventsForPrompt.length ? JSON.stringify(knownEventsForPrompt) : "[]",
      "",
      "Zasady:",
      "1. bullishPercent + bearishPercent MUSI równać się dokładnie 100 (liczby całkowite).",
      "2. confidencePercent to pewność sygnału (0-100).",
      '3. direction to "BULLISH", "BEARISH" albo "NEUTRAL / RANGE".',
      "4. Oceniaj czy sesja 09:30-16:00 NY ma szansę zamknąć się nad otwarciem 09:30 (BULLISH) czy pod otwarciem 09:30 (BEARISH). Łącz: (a) strukturę D1 (EMA20/SMA50/SMA200, RSI14, 5D/20D, PDH/PDL, NQ vs ES), (b) makro/rentowności/DXY/VIX/SMH/CL=F, (c) katalizatory polityczne i wpisy Trumpa/ceł/AI.",
      "5. W sekcji marketEvents określ:",
      "   - isBankHoliday: true jeśli w USA jest święto bankowe / giełda zamknięta albo wczesne zamknięcie. W przeciwnym razie false.",
      '   - sessionClosePL: Dla standardowego dnia roboczego futures NQ (przerwa CME o 17:00 ET) wpisz dokładnie "23:00 (Standardowo)" w czasie zimowym CET (albo "22:00" wyłącznie przy krótkim rozjeździe DST). W dni wczesnego zamknięcia podaj godzinę w czasie PL.',
      '   - majorNews: tablica stringów z kluczowymi wydarzeniami makro dla USD/NQ na ten dzień (CPI, PPI, FOMC, NFP, wystąpienia Powella, ważne decyzje celne/polityczne). KAŻDY wpis MUSI zawierać godzinę, np. "14:30 PL (08:30 ET) — CPI r/r". Jeśli nie ma, zostaw pustą tablicę [].',
      "   - tradingNote: 1 krótkie zdanie o volatility / czy warunki są dobre do tradingu w ten dzień (po polsku).",
      "6. Pisz krótko, konkretnie, po polsku.",
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        direction: {
          type: Type.STRING,
          enum: ["BULLISH", "BEARISH", "NEUTRAL / RANGE"],
        },
        bullishPercent: { type: Type.INTEGER },
        bearishPercent: { type: Type.INTEGER },
        confidencePercent: { type: Type.INTEGER },
        worldSummary: { type: Type.STRING },
        bullishDrivers: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        bearishDrivers: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        invalidation: { type: Type.STRING },
        marketEvents: {
          type: Type.OBJECT,
          properties: {
            isBankHoliday: { type: Type.BOOLEAN },
            sessionClosePL: { type: Type.STRING },
            majorNews: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            tradingNote: { type: Type.STRING },
          },
          required: [
            "isBankHoliday",
            "sessionClosePL",
            "majorNews",
            "tradingNote",
          ],
        },
      },
      required: [
        "direction",
        "bullishPercent",
        "bearishPercent",
        "confidencePercent",
        "worldSummary",
        "bullishDrivers",
        "bearishDrivers",
        "invalidation",
        "marketEvents",
      ],
    };

    const { text: rawText, modelUsed } = await generateWithFallback(
      ai,
      prompt,
      schema
    );
    const analysis = JSON.parse(rawText);

    const total =
      (analysis.bullishPercent ?? 50) + (analysis.bearishPercent ?? 50);
    const bullishPercent =
      total === 100
        ? analysis.bullishPercent
        : Math.round(
            ((analysis.bullishPercent ?? 50) / Math.max(total, 1)) * 100
          );
    const bearishPercent = 100 - bullishPercent;

    const isPreWindowPreview =
      !isCron && !isHistorical && !afterPreNy && !existingOfficial;

    const outcome = isHistorical
      ? await evaluateSessionOutcome(targetKey, analysis.direction)
      : null;

    const marketEvents = mergeMarketEvents(targetKey, analysis.marketEvents);

    const payload = {
      updatedAt: new Date().toISOString(),
      dateKey: targetKey,
      preNyTimePL,
      modelUsed,
      source: isCron
        ? "live_pre_ny_0900"
        : isHistorical
        ? "backfill_pre_ny_0900_approx"
        : isPreWindowPreview
        ? "hourly_preview"
        : "live_pre_ny_0900",
      direction: analysis.direction,
      bullishPercent,
      bearishPercent,
      confidencePercent: Math.max(
        0,
        Math.min(100, Number(analysis.confidencePercent ?? 50))
      ),
      worldSummary: analysis.worldSummary,
      bullishDrivers: analysis.bullishDrivers || [],
      bearishDrivers: analysis.bearishDrivers || [],
      invalidation: analysis.invalidation,
      marketEvents,
      trend,
      markets,
      headlinesCount: headlines.length,
      outcome,
    };

    let redisSaved = false;
    let redisError: string | null = null;

    if (redis) {
      try {
        if (isPreWindowPreview) {
          await redis.set("nq_bias_hourly_preview:" + targetKey, payload, {
            ex: 3600,
          });
        } else {
          await redis.set("nq_bias:" + targetKey, payload);
          await redis.sadd("nq_bias_dates", targetKey);
        }
        redisSaved = true;
      } catch (e: any) {
        redisError = e?.message || "Błąd zapisu do Redis";
        console.error("Redis write error:", redisError);
      }
    } else {
      redisError =
        "Brak KV_REST_API_URL / KV_REST_API_TOKEN lub UPSTASH_REDIS_REST_*";
    }

    const calendar = includeCalendar ? await getCalendarSummaries() : undefined;
    return NextResponse.json({
      ...payload,
      lockedAfter1500: !isPreWindowPreview,
      redisSaved,
      redisError,
      ...(calendar ? { calendar } : {}),
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Błąd podczas generowania biasu dla NQ." },
      { status: 500 }
    );
  }
}
