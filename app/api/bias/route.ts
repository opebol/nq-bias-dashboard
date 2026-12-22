import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import Parser from "rss-parser";
import { Redis } from "@upstash/redis";

const parser = new Parser();

const hasRedis =
  !!process.env.UPSTASH_REDIS_REST_URL &&
  !!process.env.UPSTASH_REDIS_REST_TOKEN;

const redis = hasRedis ? Redis.fromEnv() : null;

const SYMBOLS = [
  "NQ=F",
  "ES=F",
  "^TNX",
  "DX-Y.NYB",
  "^VIX",
  "NVDA",
  "AAPL",
  "MSFT",
];

const RSS_FEEDS = [
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910",
  "https://feeds.marketwatch.com/marketwatch/topstories/",
];

const MODEL_CANDIDATES = ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite"];

const NY_TZ = "America/New_York";
const WARSAW_TZ = "Europe/Warsaw";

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

/**
 * Timestamp UTC dla 09:00 America/New_York (30 min przed otwarciem sesji NY)
 * dla podanej daty YYYY-MM-DD, z uwzględnieniem DST w USA.
 */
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

async function generateWithRetry(ai: GoogleGenAI, prompt: string, schema: any) {
  let lastError: any = null;

  for (const model of MODEL_CANDIDATES) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: schema,
          },
        });
        if (response.text) {
          return cleanJsonText(response.text);
        }
        throw new Error("Gemini zwróciło pustą odpowiedź.");
      } catch (err: any) {
        lastError = err;
        const msg = String(err?.message || "");
        const isOverloaded =
          msg.includes("503") ||
          msg.includes("UNAVAILABLE") ||
          msg.includes("high demand") ||
          msg.includes("429");
        if (!isOverloaded) break;
        await sleep(attempt * 900);
      }
    }
  }

  throw lastError || new Error("Model AI jest chwilowo niedostępny.");
}

async function getMarketSnapshots(targetDate?: string) {
  const results = await Promise.all(
    SYMBOLS.map(async (symbol) => {
      try {
        if (targetDate) {
          const targetPreNy = getPreNy0900TimestampUtc(targetDate);
          const period1 = targetPreNy - 3 * 24 * 60 * 60;
          const period2 = targetPreNy + 6 * 60 * 60;
          const url =
            "[https://query1.finance.yahoo.com/v8/finance/chart/](https://query1.finance.yahoo.com/v8/finance/chart/)" +
            encodeURIComponent(symbol) +
            "?interval=1h&period1=" +
            period1 +
            "&period2=" +
            period2;
          const res = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0" },
            cache: "no-store",
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return { symbol, price: null, changePercent: null };
          const json = await res.json();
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

        const url =
          "[https://query1.finance.yahoo.com/v8/finance/chart/](https://query1.finance.yahoo.com/v8/finance/chart/)" +
          encodeURIComponent(symbol) +
          "?interval=1d&range=2d";
        const res = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0" },
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return { symbol, price: null, changePercent: null };
        const json = await res.json();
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

  return headlines.slice(0, 20);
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
    }
  > = {};

  if (!redis) return map;

  const dates = ((await redis.smembers("nq_bias_dates")) || []) as string[];
  const recentDates = dates.sort().reverse().slice(0, 120);

  await Promise.all(
    recentDates.map(async (d) => {
      try {
        const item: any = await redis.get("nq_bias:" + d);
        if (item) {
          map[d] = {
            direction: item.direction,
            bullishPercent: item.bullishPercent,
            bearishPercent: item.bearishPercent,
            confidencePercent: item.confidencePercent,
            source: item.source,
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
    if (mode === "calendar") {
      const calendar = await getCalendarSummaries();
      return NextResponse.json({ calendar });
    }

    const isCron = req.nextUrl.searchParams.get("cron") === "1";
    if (isCron) {
      const cronSecret = process.env.CRON_SECRET;
      if (cronSecret) {
        const auth = req.headers.get("authorization");
        if (auth !== `Bearer ${cronSecret}`) {
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
      }
      // Zapis tylko pół godziny przed otwarciem NY (09:xx America/New_York)
      const hourNY = getHourInZone(new Date(), NY_TZ);
      if (hourNY !== 9) {
        return NextResponse.json({
          skipped: true,
          reason: `W Nowym Jorku jest godzina ${hourNY}:xx (czeka na 09:xx).`,
        });
      }
    }

    const requestedDate = req.nextUrl.searchParams.get("date");
    if (requestedDate && !isValidDateKey(requestedDate)) {
      return NextResponse.json(
        { error: "Nieprawidłowy format daty. Użyj YYYY-MM-DD." },
        { status: 400 }
      );
    }

    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
    const todayKey = getTodayKey();
    const targetKey = requestedDate || todayKey;
    const isHistorical = targetKey < todayKey;
    const preNyTimePL = formatPreNyLabelPL(targetKey);

    if (!forceRefresh && !isCron && redis) {
      const saved: any = await redis.get("nq_bias:" + targetKey);
      if (saved) {
        const calendar = await getCalendarSummaries();
        return NextResponse.json({
          ...saved,
          dateKey: targetKey,
          preNyTimePL: saved.preNyTimePL || preNyTimePL,
          calendar,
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

    const ai = new GoogleGenAI({ apiKey });

    const headlinesText = isHistorical
      ? `- Analiza historyczna dla daty ${targetKey} na moment 09:00 czasu NY (ok. ${preNyTimePL} czasu PL, 30 min przed otwarciem sesji). Brak archiwalnych RSS. NIE używaj wiedzy o tym, jak zamknął się ten dzień ani co wydarzyło się później.`
      : headlines.length
      ? headlines.map((h) => "- " + h).join("\n")
      : "- Brak nagłówków RSS (bazuj na korelacjach)";

    const prompt = [
      "Jesteś analitykiem makroekonomicznym i rynkowym specjalizującym się WYŁĄCZNIE w Nasdaq 100 (NQ).",
      `Oceń GŁÓWNY bias (wyższy interwał / sesja główna, NIE szum z 1m czy 5m) oraz sytuację kalendarzowo-sesyjną dla NQ na dzień ${targetKey} na moment 09:00 NY (ok. ${preNyTimePL} PL).`,
      "",
      "Dane rynkowe (Yahoo Finance):",
      JSON.stringify(markets, null, 2),
      "",
      "Nagłówki / Kontekst:",
      headlinesText,
      "",
      "Zasady:",
      "1. bullishPercent + bearishPercent MUSI równać się dokładnie 100 (liczby całkowite).",
      "2. confidencePercent to pewność sygnału (0-100).",
      '3. direction to "BULLISH", "BEARISH" albo "NEUTRAL / RANGE".',
      "4. W sekcji marketEvents określ:",
      "   - isBankHoliday: true jeśli w USA jest święto bankowe / giełda zamknięta albo wczesne zamknięcie. W przeciwnym razie false.",
      "   - sessionClosePL: dokładna godzina zamknięcia regularnej/futures sesji NQ w CZASIE POLSKIM (uwzględniając zmianę czasu USA vs Polska).",
      "   - majorNews: tablica stringów z kluczowymi wydarzeniami makro dla USD/NQ na ten dzień (CPI, PPI, FOMC, NFP, wystąpienia Powella, itp.). Jeśli nie ma, zostaw pustą tablicę [].",
      "   - tradingNote: 1 krótkie zdanie o volatility / czy warunki są dobre do tradingu w ten dzień (po polsku).",
      "5. Pisz krótko, konkretnie, po polsku.",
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

    const rawText = await generateWithRetry(ai, prompt, schema);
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

    const existingOfficial: any =
      redis && !isCron ? await redis.get("nq_bias:" + targetKey) : null;
    const preserveOfficial =
      forceRefresh && existingOfficial?.source === "live_pre_ny_0900";

    const payload = {
      updatedAt: new Date().toISOString(),
      dateKey: targetKey,
      preNyTimePL,
      source: isCron
        ? "live_pre_ny_0900"
        : preserveOfficial
        ? "manual_override"
        : isHistorical
        ? "backfill_pre_ny_0900_approx"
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
      marketEvents: analysis.marketEvents || {
        isBankHoliday: false,
        sessionClosePL: "23:00 (Standardowo)",
        majorNews: [],
        tradingNote: "Brak szczególnych ostrzeżeń kalendarzowych.",
      },
      markets,
      headlinesCount: headlines.length,
    };

    if (redis) {
      if (preserveOfficial) {
        await redis.set("nq_bias_manual:" + targetKey, payload);
      } else {
        await redis.set("nq_bias:" + targetKey, payload);
        await redis.sadd("nq_bias_dates", targetKey);
      }
    }

    const calendar = await getCalendarSummaries();
    return NextResponse.json({ ...payload, calendar });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Błąd podczas generowania biasu dla NQ." },
      { status: 500 }
    );
  }
}
