import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import Parser from "rss-parser";
import { Redis } from "@upstash/redis";

const parser = new Parser({ timeout: 3500 });

const redisUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const redisToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

const redis =
  redisUrl && redisToken
    ? new Redis({ url: redisUrl, token: redisToken })
    : null;

const RSS_FEEDS = [
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
  "https://feeds.marketwatch.com/marketwatch/topstories/",
];

const GEMINI_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];

const WARSAW_TZ = "Europe/Warsaw";
const NY_TZ = "America/New_York";

type SearchSnippet = {
  title: string;
  url: string;
  snippet: string;
  datePublished?: string;
};

type FFEvent = {
  title: string;
  country: string;
  currency?: string;
  date: string;
  impact: string;
  forecast?: string;
  previous?: string;
};

type CMEHolidayRule = {
  kind: "CLOSED" | "EARLY_CLOSE" | "NO_EVENING_ROLL";
  name: string;
  closePL?: string;
};

// Twardy kalendarz CME Equity Index Futures (MNQ) dla 2026-2027
const CME_MNQ_RULES: Record<string, CMEHolidayRule> = {
  "2026-01-01": { kind: "CLOSED", name: "New Year's Day" },
  "2026-01-19": { kind: "CLOSED", name: "MLK Jr. Day" },
  "2026-02-16": { kind: "CLOSED", name: "Presidents' Day" },
  "2026-04-03": { kind: "CLOSED", name: "Good Friday" },
  "2026-05-25": { kind: "CLOSED", name: "Memorial Day" },
  "2026-06-19": { kind: "CLOSED", name: "Juneteenth" },
  "2026-07-03": { kind: "CLOSED", name: "Independence Day (observed)" },
  "2026-09-07": { kind: "CLOSED", name: "Labor Day" },
  "2026-11-26": { kind: "CLOSED", name: "Thanksgiving Day" },
  "2026-11-27": { kind: "EARLY_CLOSE", name: "Black Friday", closePL: "19:15 PL (early close)" },
  "2026-12-24": { kind: "EARLY_CLOSE", name: "Christmas Eve", closePL: "19:15 PL (early close)" },
  "2026-12-25": { kind: "CLOSED", name: "Christmas Day" },
  "2026-12-31": { kind: "NO_EVENING_ROLL", name: "New Year's Eve (brak sesji wieczornej)" },

  "2027-01-01": { kind: "CLOSED", name: "New Year's Day" },
  "2027-01-18": { kind: "CLOSED", name: "MLK Jr. Day" },
  "2027-02-15": { kind: "CLOSED", name: "Presidents' Day" },
  "2027-03-26": { kind: "CLOSED", name: "Good Friday" },
  "2027-05-31": { kind: "CLOSED", name: "Memorial Day" },
  "2027-06-18": { kind: "CLOSED", name: "Juneteenth (observed)" },
  "2027-07-05": { kind: "CLOSED", name: "Independence Day (observed)" },
  "2027-09-06": { kind: "CLOSED", name: "Labor Day" },
  "2027-11-25": { kind: "CLOSED", name: "Thanksgiving Day" },
  "2027-11-26": { kind: "EARLY_CLOSE", name: "Black Friday", closePL: "19:15 PL (early close)" },
  "2027-12-24": { kind: "CLOSED", name: "Christmas Day (observed)" },
};

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: WARSAW_TZ });
}

function isWeekend(dateKey: string): boolean {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

function getNyToPlOffsetHours(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d, 18, 0, 0));
  const hourIn = (tz: string) =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        hour12: false,
      }).format(probe)
    );
  let diff = hourIn(WARSAW_TZ) - hourIn(NY_TZ);
  if (diff < 0) diff += 24;
  return diff;
}

function buildBaseSession(dateKey: string) {
  if (isWeekend(dateKey)) {
    return {
      isBankHoliday: true,
      shouldTrade: "NO" as const,
      tradeVerdictTitle: "Weekend — rynek zamknięty",
      tradeReason: "W soboty i niedziele MNQ nie ma sesji.",
      sessionClosePL: "Rynek zamknięty (weekend)",
      avoidWindowPL: "Cały dzień (weekend)",
      isClosed: true,
    };
  }

  const rule = CME_MNQ_RULES[dateKey];
  if (rule?.kind === "CLOSED") {
    return {
      isBankHoliday: true,
      shouldTrade: "NO" as const,
      tradeVerdictTitle: `CME zamknięte: ${rule.name}`,
      tradeReason: `Święto giełdowe USA (${rule.name}) — brak standardowej sesji MNQ.`,
      sessionClosePL: `Zamknięte (${rule.name})`,
      avoidWindowPL: "Cała sesja (CME Holiday)",
      isClosed: true,
    };
  }

  const diff = getNyToPlOffsetHours(dateKey);
  const nyOpenPL = `${9 + diff}:30 PL`;
  const nyCashClosePL = `${16 + diff}:00 PL`;
  const globexClosePL = `${17 + diff}:00 PL`;

  if (rule?.kind === "EARLY_CLOSE") {
    return {
      isBankHoliday: true,
      shouldTrade: "CAUTION" as const,
      tradeVerdictTitle: `Early close: ${rule.name}`,
      tradeReason: `Skrócona sesja MNQ (${rule.name}) — niższa płynność po południu.`,
      sessionClosePL: rule.closePL || "19:15 PL (early close)",
      avoidWindowPL: "Po 18:45 PL (domykanie pozycji)",
      isClosed: false,
    };
  }

  if (rule?.kind === "NO_EVENING_ROLL") {
    return {
      isBankHoliday: false,
      shouldTrade: "CAUTION" as const,
      tradeVerdictTitle: "Sylwester — bez sesji wieczornej",
      tradeReason:
        "CME kończy dzień standardowo, ale bez wieczornego otwarcia na kolejną sesję.",
      sessionClosePL: `${nyCashClosePL} cash / ${globexClosePL} Globex (brak rolla)`,
      avoidWindowPL: `${nyOpenPL}–${9 + diff}:45 PL (otwarcie NY)`,
      isClosed: false,
    };
  }

  return {
    isBankHoliday: false,
    shouldTrade: "YES" as const,
    tradeVerdictTitle: "Standardowa sesja MNQ",
    tradeReason: `Brak święta CME. Sesja NY startuje o ${nyOpenPL}.`,
    sessionClosePL: `${nyCashClosePL} cash / ${globexClosePL} Globex`,
    avoidWindowPL: `${nyOpenPL}–${9 + diff}:45 PL (otwarcie NY)`,
    isClosed: false,
  };
}

function isoToWarsawDateKey(isoDate: string): string {
  const dt = new Date(isoDate);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleDateString("sv-SE", { timeZone: WARSAW_TZ });
}

function isoToWarsawHM(isoDate: string): string {
  const dt = new Date(isoDate);
  if (Number.isNaN(dt.getTime())) return "";
  return new Intl.DateTimeFormat("pl-PL", {
    timeZone: WARSAW_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
}

function hmToMinutes(hm: string): number | null {
  const m = hm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function minutesToHM(total: number): string {
  const norm = ((total % 1440) + 1440) % 1440;
  const h = String(Math.floor(norm / 60)).padStart(2, "0");
  const min = String(norm % 60).padStart(2, "0");
  return `${h}:${min}`;
}

async function fetchForexFactoryUsdThisWeek(targetKey: string) {
  try {
    const res = await fetch(
      "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
      {
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
        headers: { "User-Agent": "Mozilla/5.0" },
      }
    );
    if (!res.ok) return [] as { timePL: string; impact: string; title: string }[];
    const rows = (await res.json()) as FFEvent[];
    if (!Array.isArray(rows)) return [];

    return rows
      .filter((ev) => {
        const ccy = String(ev?.currency || ev?.country || "").toUpperCase();
        if (ccy !== "USD") return false;
        const impact = String(ev?.impact || "").toLowerCase();
        if (impact !== "high" && impact !== "medium") return false;
        if (/bank holiday/i.test(String(ev?.title || ""))) return false;
        return isoToWarsawDateKey(ev.date) === targetKey;
      })
      .map((ev) => ({
        timePL: isoToWarsawHM(ev.date),
        impact: String(ev.impact || "Medium"),
        title: String(ev.title || "").trim(),
      }));
  } catch {
    return [];
  }
}

async function fetchLangSearchUsd(
  targetKey: string,
  isHistorical: boolean
): Promise<SearchSnippet[]> {
  const apiKey = process.env.LANGSEARCH_API_KEY;
  if (!apiKey) return [];

  const queries = [
    `site:forexfactory.com USD ${targetKey} CPI PPI NFP FOMC`,
    `US economic calendar USD ${targetKey} CPI PPI FOMC claims`,
  ];

  const collected: SearchSnippet[] = [];
  for (const query of queries) {
    try {
      const res = await fetch("https://api.langsearch.com/v1/web-search", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query,
          freshness: isHistorical ? "noLimit" : "oneWeek",
          summary: false,
          count: 5,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const values: any[] = json?.data?.webPages?.value || [];
      for (const item of values) {
        collected.push({
          title: String(item?.name || ""),
          url: String(item?.url || ""),
          snippet: String(item?.snippet || "").slice(0, 240),
          datePublished: item?.datePublished ? String(item.datePublished) : undefined,
        });
      }
    } catch {
      // Pomijamy błąd pojedynczego zapytania
    }
  }
  return collected.slice(0, 8);
}

async function fetchRssUsd(): Promise<string[]> {
  const out: string[] = [];
  await Promise.all(
    RSS_FEEDS.map(async (url) => {
      try {
        const res = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) return;
        const xml = await res.text();
        const feed = await parser.parseString(xml);
        for (const item of (feed.items || []).slice(0, 5)) {
          if (item.title) out.push(item.title);
        }
      } catch {
        // Ignoruj
      }
    })
  );
  return out.slice(0, 8);
}

function buildAvoidWindowFromUsdEvents(
  events: { timePL: string; impact: string; title: string }[],
  fallbackWindow: string
): string {
  const highTimed = events
    .filter((e) => e.impact.toLowerCase() === "high" && e.timePL)
    .map((e) => ({ ...e, mins: hmToMinutes(e.timePL) }))
    .filter((e) => e.mins !== null) as {
    timePL: string;
    impact: string;
    title: string;
    mins: number;
  }[];

  if (highTimed.length === 0) return fallbackWindow;

  const first = highTimed[0];
  const start = minutesToHM(first.mins - 5);
  const end = minutesToHM(first.mins + 15);
  return `${start}–${end} PL (${first.title})`;
}

function cleanJsonText(raw: string): string {
  return raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

async function summarizeUsdWithGemini(
  targetKey: string,
  usdEvents: { timePL: string; impact: string; title: string }[],
  snippets: SearchSnippet[],
  rss: string[]
) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const ai = new GoogleGenAI({ apiKey });
  const schema = {
    type: Type.OBJECT,
    properties: {
      shouldTrade: { type: Type.STRING, enum: ["YES", "CAUTION", "NO"] },
      tradeVerdictTitle: { type: Type.STRING },
      tradeReason: { type: Type.STRING },
      majorNews: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ["shouldTrade", "tradeVerdictTitle", "tradeReason", "majorNews"],
  };

  const prompt = [
    `Jesteś asystentem MNQ. Interesują Cię WYŁĄCZNIE wydarzenia USD dla daty ${targetKey}.`,
    "Nie wymyślaj godzin ani odczytów, których nie ma w danych.",
    `USD z Forex Factory: ${
      usdEvents.length
        ? usdEvents
            .map((e) => `${e.timePL || "?"} PL [${e.impact}] ${e.title}`)
            .join(" | ")
        : "brak w feedzie tygodniowym"
    }`,
    `Snippety: ${
      snippets.length
        ? snippets.map((s) => `${s.title}: ${s.snippet}`).join(" | ")
        : "brak"
    }`,
    `RSS: ${rss.length ? rss.join(" | ") : "brak"}`,
    "Zwróć JSON po polsku: shouldTrade (YES/CAUTION/NO), tradeVerdictTitle, tradeReason, majorNews (tylko USD).",
  ].join("\n");

  for (const model of GEMINI_MODELS) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const res = await Promise.race([
        ai.models.generateContent({
          model,
          contents: prompt,
          config: { responseMimeType: "application/json", responseSchema: schema },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), 6500);
        }),
      ]);
      if (res?.text) {
        return { parsed: JSON.parse(cleanJsonText(res.text)), modelUsed: model };
      }
    } catch {
      // Kolejny model
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return null;
}

export async function GET(req: NextRequest) {
  try {
    const mode = req.nextUrl.searchParams.get("mode");
    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";

    if (mode === "clear") {
      if (!redis) {
        return NextResponse.json({ error: "Brak Redis" }, { status: 500 });
      }
      const dates = ((await redis.smembers("mnq_session_dates")) || []) as string[];
      for (const d of dates) await redis.del("mnq_session:" + d);
      await redis.del("mnq_session_dates");
      return NextResponse.json({ cleared: true, deleted: dates.length });
    }

    const requestedDate = req.nextUrl.searchParams.get("date");
    if (requestedDate && !isValidDateKey(requestedDate)) {
      return NextResponse.json({ error: "Zły format daty YYYY-MM-DD" }, { status: 400 });
    }

    const todayKey = getTodayKey();
    const targetKey = requestedDate || todayKey;
    const isHistorical = targetKey < todayKey;
    const cacheKey = "mnq_session:" + targetKey;

    if (redis && !forceRefresh) {
      const cached: any = await redis.get(cacheKey);
      if (cached) return NextResponse.json({ ...cached, cached: true });
    }

    const base = buildBaseSession(targetKey);

    if (base.isClosed) {
      const payload = {
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "cme-calendar",
        searchSource: "CME MNQ Schedule",
        verified: true,
        shouldTrade: base.shouldTrade,
        tradeVerdictTitle: base.tradeVerdictTitle,
        tradeReason: base.tradeReason,
        isBankHoliday: base.isBankHoliday,
        sessionClosePL: base.sessionClosePL,
        avoidWindowPL: base.avoidWindowPL,
        majorNews: [base.tradeVerdictTitle],
      };
      if (redis) {
        await redis.set(cacheKey, payload, isHistorical ? undefined : { ex: 21600 });
        await redis.sadd("mnq_session_dates", targetKey);
      }
      return NextResponse.json({ ...payload, cached: false });
    }

    const [ffUsd, snippets, rss] = await Promise.all([
      fetchForexFactoryUsdThisWeek(targetKey),
      fetchLangSearchUsd(targetKey, isHistorical),
      !isHistorical ? fetchRssUsd() : Promise.resolve([]),
    ]);

    const avoidWindowPL = buildAvoidWindowFromUsdEvents(ffUsd, base.avoidWindowPL);
    const hasHighUsd = ffUsd.some((e) => e.impact.toLowerCase() === "high");

    const ai = await summarizeUsdWithGemini(targetKey, ffUsd, snippets, rss);

    const ffNews = ffUsd.map(
      (e) => `${e.timePL ? `${e.timePL} PL ` : ""}USD [${e.impact.toUpperCase()}] ${e.title}`
    );

    const majorNews =
      ffNews.length > 0
        ? ffNews
        : Array.isArray(ai?.parsed?.majorNews) && ai.parsed.majorNews.length > 0
        ? ai.parsed.majorNews
        : isHistorical
        ? ["Brak zarchiwizowanych wydarzeń USD w cache dla tej daty"]
        : snippets.slice(0, 4).map((s) => s.title);

    const shouldTrade =
      base.shouldTrade === "CAUTION"
        ? "CAUTION"
        : hasHighUsd || ai?.parsed?.shouldTrade === "CAUTION"
        ? "CAUTION"
        : ai?.parsed?.shouldTrade || base.shouldTrade;

    const payload = {
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed: ai?.modelUsed || "cme+ff-usd",
      searchSource:
        ffUsd.length > 0
          ? "CME + Forex Factory (USD)"
          : isHistorical
          ? "CME + Archiwum/Cache"
          : "CME + LangSearch/RSS",
      verified: ffUsd.length > 0 || isHistorical === false,
      shouldTrade,
      tradeVerdictTitle: ai?.parsed?.tradeVerdictTitle || base.tradeVerdictTitle,
      tradeReason: ai?.parsed?.tradeReason || base.tradeReason,
      isBankHoliday: base.isBankHoliday,
      sessionClosePL: base.sessionClosePL,
      avoidWindowPL,
      majorNews,
    };

    if (redis && (ffUsd.length > 0 || !isHistorical)) {
      await redis.set(cacheKey, payload, isHistorical ? undefined : { ex: 21600 });
      await redis.sadd("mnq_session_dates", targetKey);
    }

    return NextResponse.json({ ...payload, cached: false });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Błąd endpointu /api/bias" },
      { status: 500 }
    );
  }
}
