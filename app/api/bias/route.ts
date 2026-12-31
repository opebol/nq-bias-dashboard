import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import { Redis } from "@upstash/redis";

const redisUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const redisToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

const redis =
  redisUrl && redisToken
    ? new Redis({ url: redisUrl, token: redisToken })
    : null;

// Aktualne modele Gemini API (bez 2.5 / 2.0)
const GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];

const WARSAW_TZ = "Europe/Warsaw";

type MacroEvent = {
  title: string;
  timePL: string;
  isoDate: string;
  impact: "HIGH";
  source: "TradingView" | "ForexFactory";
  forecast?: string;
  previous?: string;
  actual?: string;
};

type SearchSnippet = {
  title: string;
  url: string;
  snippet: string;
};

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: WARSAW_TZ });
}

function isWeekend(dateKey: string): boolean {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

function getPlNyOffsetHours(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d, 18, 0, 0));
  const getHour = (tz: string) =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        hour12: false,
      }).format(probe)
    );
  let diff = getHour("Europe/Warsaw") - getHour("America/New_York");
  if (diff < 0) diff += 24;
  return diff;
}

function formatToWarsawTime(isoDate: string): string {
  try {
    const dt = new Date(isoDate);
    if (Number.isNaN(dt.getTime())) return "";
    return new Intl.DateTimeFormat("pl-PL", {
      timeZone: WARSAW_TZ,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(dt);
  } catch {
    return "";
  }
}

function isoToWarsawDateKey(isoDate: string): string {
  try {
    const dt = new Date(isoDate);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleDateString("sv-SE", { timeZone: WARSAW_TZ });
  } catch {
    return "";
  }
}

/**
 * 1. TradingView Economic Calendar API (dynamicznie dla dat historycznych, bieżących i przyszłych)
 * Filtr: WYŁĄCZNIE kraj = US (USD) oraz importance = 1 (High Impact).
 */
async function getTradingViewHighImpactUSD(
  dateKey: string
): Promise<MacroEvent[]> {
  try {
    const [y, m, d] = dateKey.split("-").map(Number);
    const fromDt = new Date(Date.UTC(y, m - 1, d - 1, 20, 0, 0));
    const toDt = new Date(Date.UTC(y, m - 1, d + 1, 4, 0, 0));

    const url =
      `https://economic-calendar.tradingview.com/events` +
      `?from=${encodeURIComponent(fromDt.toISOString())}` +
      `&to=${encodeURIComponent(toDt.toISOString())}` +
      `&countries=US`;

    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: {
        Origin: "https://www.tradingview.com",
        Referer: "https://www.tradingview.com/",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
    });

    if (!res.ok) return [];
    const json = await res.json();
    const events: any[] = Array.isArray(json?.result) ? json.result : [];

    return events
      .filter((ev) => {
        if (!ev) return false;
        if (Number(ev.importance) !== 1) return false;
        if (String(ev.country || "").toUpperCase() !== "US") return false;
        if (/holiday/i.test(String(ev.title || ""))) return false;
        return isoToWarsawDateKey(ev.date) === dateKey;
      })
      .map((ev) => ({
        title: String(ev.title || "").trim(),
        timePL: formatToWarsawTime(ev.date),
        isoDate: String(ev.date),
        impact: "HIGH" as const,
        source: "TradingView" as const,
        forecast: ev.forecast != null ? String(ev.forecast) : undefined,
        previous: ev.previous != null ? String(ev.previous) : undefined,
        actual: ev.actual != null ? String(ev.actual) : undefined,
      }));
  } catch {
    return [];
  }
}

/**
 * 2. Forex Factory JSON (bieżący tydzień jako dodatkowe potwierdzenie USD High Impact)
 */
async function getForexFactoryThisWeekUSD(
  dateKey: string
): Promise<MacroEvent[]> {
  try {
    const res = await fetch(
      "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
      {
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; NQBiasDashboard/1.0)",
        },
      }
    );
    if (!res.ok) return [];
    const items: any[] = await res.json();
    if (!Array.isArray(items)) return [];

    return items
      .filter((ev) => {
        if (!ev || ev.country !== "USD") return false;
        if (String(ev.impact || "").toLowerCase() !== "high") return false;
        if (/bank holiday/i.test(String(ev.title || ""))) return false;
        return isoToWarsawDateKey(ev.date) === dateKey;
      })
      .map((ev) => ({
        title: String(ev.title || "").trim(),
        timePL: formatToWarsawTime(ev.date),
        isoDate: String(ev.date),
        impact: "HIGH" as const,
        source: "ForexFactory" as const,
        forecast: ev.forecast ? String(ev.forecast) : undefined,
        previous: ev.previous ? String(ev.previous) : undefined,
      }));
  } catch {
    return [];
  }
}

function mergeHighImpactEvents(
  tvEvents: MacroEvent[],
  ffEvents: MacroEvent[]
): MacroEvent[] {
  const map = new Map<string, MacroEvent>();

  for (const ev of [...tvEvents, ...ffEvents]) {
    const normTitle = ev.title
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 18);
    const key = `${ev.timePL}-${normTitle}`;
    if (!map.has(key)) {
      map.set(key, ev);
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    a.isoDate.localeCompare(b.isoDate)
  );
}

/**
 * 3. Wyszukiwanie statusu sesji CME / NYSE (święta i early close) — bez dat na sztywno
 */
async function checkCmeHolidayViaLangSearch(
  dateKey: string
): Promise<SearchSnippet[]> {
  const apiKey = process.env.LANGSEARCH_API_KEY;
  if (!apiKey) return [];

  try {
    const res = await fetch("https://api.langsearch.com/v1/web-search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: `site:cmegroup.com OR site:nyse.com "holiday" OR "early close" equity index futures ${dateKey}`,
        freshness: "noLimit",
        summary: false,
        count: 5,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) return [];
    const json = await res.json();
    const values: any[] = json?.data?.webPages?.value || [];

    return values.slice(0, 5).map((item) => ({
      title: String(item?.name || ""),
      url: String(item?.url || ""),
      snippet: String(item?.snippet || item?.summary || "").slice(0, 280),
    }));
  } catch {
    return [];
  }
}

function buildAvoidWindowFromEvents(
  events: MacroEvent[],
  nyOpenHour: number
): string {
  if (events.length === 0) {
    return `${nyOpenHour}:30–${nyOpenHour}:45 PL (otwarcie NY)`;
  }

  const first = events[0];
  if (first.timePL && /^\d{2}:\d{2}$/.test(first.timePL)) {
    const [hh, mm] = first.timePL.split(":").map(Number);
    const totalMin = hh * 60 + mm;
    const startMin = Math.max(0, totalMin - 5);
    const endMin = Math.min(23 * 60 + 59, totalMin + 15);
    const fmt = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(
        m % 60
      ).padStart(2, "0")}`;
    return `${fmt(startMin)}–${fmt(endMin)} PL (${first.title})`;
  }

  return `${nyOpenHour}:30–${nyOpenHour}:45 PL (otwarcie NY)`;
}

function formatEventLine(ev: MacroEvent): string {
  const details: string[] = [];
  if (ev.actual) details.push(`actual: ${ev.actual}`);
  if (ev.forecast) details.push(`prognoza: ${ev.forecast}`);
  if (ev.previous) details.push(`poprz.: ${ev.previous}`);
  const suffix = details.length ? ` (${details.join(", ")})` : "";
  return `${ev.timePL ? `${ev.timePL} PL ` : ""}[HIGH USD] ${ev.title}${suffix}`;
}

function cleanJsonText(raw: string): string {
  return raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

async function generateWithFallback(
  ai: GoogleGenAI,
  prompt: string,
  schema: any
): Promise<{ text: string; modelUsed: string } | null> {
  for (const modelName of GEMINI_MODELS) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: schema,
          },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), 8000);
        }),
      ]);
      if (response?.text) {
        return { text: cleanJsonText(response.text), modelUsed: modelName };
      }
    } catch {
      // kolejny model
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
    const isCron = req.nextUrl.searchParams.get("cron") === "1";

    if (isCron && process.env.CRON_SECRET) {
      const auth = req.headers.get("authorization");
      if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    if (mode === "clear") {
      if (!redis) {
        return NextResponse.json(
          { error: "Brak połączenia z Redis." },
          { status: 500 }
        );
      }
      const dates = ((await redis.smembers("mnq_session_dates")) ||
        []) as string[];
      for (const d of dates) await redis.del("mnq_session:" + d);
      await redis.del("mnq_session_dates");
      return NextResponse.json({ cleared: true, deleted: dates.length });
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
    const cacheKey = "mnq_session:" + targetKey;

    if (redis && !forceRefresh) {
      const cached: any = await redis.get(cacheKey);
      if (cached && cached.sessionClosePL && cached.avoidWindowPL) {
        return NextResponse.json({ ...cached, cached: true });
      }
    }

    if (isWeekend(targetKey)) {
      const weekendPayload = {
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "calendar-weekend",
        searchSource: "Weekend",
        verified: true,
        shouldTrade: "NO",
        tradeVerdictTitle: "Weekend — rynek zamknięty",
        tradeReason: "W soboty i niedziele kontrakty futures MNQ są zamknięte.",
        isBankHoliday: true,
        sessionClosePL: "Rynek zamknięty (weekend)",
        avoidWindowPL: "Cały dzień (brak sesji)",
        majorNews: [],
      };
      return NextResponse.json({ ...weekendPayload, cached: false });
    }

    const diffHours = getPlNyOffsetHours(targetKey);
    const nyOpenHour = 9 + diffHours;
    const nyCloseHour = 16 + diffHours;
    const cmeCloseHour = 17 + diffHours;
    const defaultClosePL = `${nyCloseHour}:00 PL (NY) / ${cmeCloseHour}:00 PL (CME MNQ)`;

    const [tvEvents, ffEvents, cmeSnippets] = await Promise.all([
      getTradingViewHighImpactUSD(targetKey),
      getForexFactoryThisWeekUSD(targetKey),
      checkCmeHolidayViaLangSearch(targetKey),
    ]);

    const highImpactEvents = mergeHighImpactEvents(tvEvents, ffEvents);
    const majorNews = highImpactEvents.map(formatEventLine);
    const computedAvoidWindow = buildAvoidWindowFromEvents(
      highImpactEvents,
      nyOpenHour
    );

    const sources: string[] = [];
    if (tvEvents.length > 0) sources.push("TradingView Calendar (US High)");
    if (ffEvents.length > 0) sources.push("Forex Factory (USD High)");
    if (cmeSnippets.length > 0) sources.push("CME/NYSE Search");
    const searchSource = sources.length
      ? sources.join(" + ")
      : "TradingView/CME (brak High Impact USD)";

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const noAiPayload = {
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "direct-api",
        searchSource,
        verified: true,
        shouldTrade: highImpactEvents.length > 0 ? "CAUTION" : "YES",
        tradeVerdictTitle:
          highImpactEvents.length > 0
            ? `${highImpactEvents.length}x High Impact USD`
            : "Brak High Impact USD",
        tradeReason:
          highImpactEvents.length > 0
            ? `Wykryto ${highImpactEvents.length} wydarzeń High Impact dla USD (MNQ).`
            : `Brak wydarzeń High Impact dla USD w tym dniu. Standardowa sesja NY (otwarcie ${nyOpenHour}:30 PL).`,
        isBankHoliday: false,
        sessionClosePL: defaultClosePL,
        avoidWindowPL: computedAvoidWindow,
        majorNews,
      };
      if (redis) {
        await redis.set(
          cacheKey,
          noAiPayload,
          isHistorical ? undefined : { ex: 14400 }
        );
        await redis.sadd("mnq_session_dates", targetKey);
      }
      return NextResponse.json({ ...noAiPayload, cached: false });
    }

    const ai = new GoogleGenAI({ apiKey });

    const cmeText = cmeSnippets.length
      ? cmeSnippets
          .map(
            (s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\nOpis: ${s.snippet}`
          )
          .join("\n\n")
      : "- Brak wzmianek o święcie lub skróconej sesji na CME/NYSE.";

    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Nasdaq 100).",
      `Data sesji: ${targetKey} (${isHistorical ? "HISTORYCZNA" : "BIEŻĄCA"}).`,
      "Nie używaj żadnej listy świąt z pamięci. Opieraj się wyłącznie na poniższych danych.",
      "",
      "Potwierdzone wydarzenia USD HIGH IMPACT (TradingView / Forex Factory):",
      majorNews.length
        ? majorNews.map((n) => `- ${n}`).join("\n")
        : "- Brak High Impact USD w tym dniu.",
      "",
      "Wyniki CME / NYSE (czy jest święto / early close dla Equity Index Futures):",
      cmeText,
      "",
      `Standardowe zamknięcie sesji w tym dniu (gdy brak early close): ${defaultClosePL}`,
      `Wyliczone okno do uniknięcia na bazie High Impact USD: ${computedAvoidWindow}`,
      "",
      "Zwróć JSON wyłącznie po polsku:",
      '1. shouldTrade: "NO" (pełne zamknięcie giełdy USA wg CME/NYSE), "CAUTION" (early close lub High Impact USD), albo "YES".',
      "2. isBankHoliday: boolean (true TYLKO jeśli źródła CME/NYSE potwierdzają święto lub early close dla akcji/MNQ).",
      `3. sessionClosePL: jeśli jest early close z CME/NYSE — podaj godzinę w PL; w przeciwnym razie dokładnie "${defaultClosePL}".`,
      "4. tradeVerdictTitle: krótki nagłówek 2-6 słów.",
      "5. tradeReason: 1-2 zdania podsumowania dla tradera MNQ.",
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        shouldTrade: { type: Type.STRING, enum: ["YES", "CAUTION", "NO"] },
        isBankHoliday: { type: Type.BOOLEAN },
        sessionClosePL: { type: Type.STRING },
        tradeVerdictTitle: { type: Type.STRING },
        tradeReason: { type: Type.STRING },
      },
      required: [
        "shouldTrade",
        "isBankHoliday",
        "sessionClosePL",
        "tradeVerdictTitle",
        "tradeReason",
      ],
    };

    const aiResult = await generateWithFallback(ai, prompt, schema);
    const parsed = aiResult ? JSON.parse(aiResult.text) : null;

    const payload = {
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed: aiResult?.modelUsed || "direct-api",
      searchSource,
      verified: true,
      shouldTrade:
        parsed?.shouldTrade ||
        (highImpactEvents.length > 0 ? "CAUTION" : "YES"),
      tradeVerdictTitle:
        parsed?.tradeVerdictTitle ||
        (highImpactEvents.length > 0
          ? `${highImpactEvents.length}x High Impact USD`
          : "Standardowa sesja NY"),
      tradeReason:
        parsed?.tradeReason ||
        (highImpactEvents.length > 0
          ? `Wykryto ${highImpactEvents.length} wydarzeń High Impact dla USD.`
          : `Brak wydarzeń High Impact dla USD. Standardowa sesja MNQ.`),
      isBankHoliday: Boolean(parsed?.isBankHoliday),
      sessionClosePL: parsed?.sessionClosePL || defaultClosePL,
      avoidWindowPL:
        parsed?.isBankHoliday && parsed?.shouldTrade === "NO"
          ? "Cała sesja (Bank Holiday)"
          : computedAvoidWindow,
      majorNews,
    };

    if (redis) {
      await redis.set(
        cacheKey,
        payload,
        isHistorical ? undefined : { ex: 14400 }
      );
      await redis.sadd("mnq_session_dates", targetKey);
    }

    return NextResponse.json({ ...payload, cached: false });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Błąd podczas sprawdzania sesji MNQ." },
      { status: 500 }
    );
  }
}
