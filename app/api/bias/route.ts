import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import { Redis } from "@upstash/redis";

export const maxDuration = 25;

const CACHE_VERSION = "v2";

const redisUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const redisToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

const redis =
  redisUrl && redisToken
    ? new Redis({ url: redisUrl, token: redisToken })
    : null;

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

type HolidayInfo = {
  isHoliday: boolean;
  name?: string;
  fullClose: boolean; // true = rynek zamknięty (np. New Year's Day, Christmas)
  earlyCloseNote?: string;
};

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: WARSAW_TZ });
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toDateKeyUTC(year: number, month1Based: number, day: number): string {
  return `${year}-${pad2(month1Based)}-${pad2(day)}`;
}

function isWeekend(dateKey: string): boolean {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

function nthWeekdayOfMonthUTC(
  year: number,
  month1Based: number,
  weekday0Sun: number,
  n: number
): string {
  const firstDow = new Date(Date.UTC(year, month1Based - 1, 1)).getUTCDay();
  const day = 1 + ((weekday0Sun - firstDow + 7) % 7) + (n - 1) * 7;
  return toDateKeyUTC(year, month1Based, day);
}

function lastWeekdayOfMonthUTC(
  year: number,
  month1Based: number,
  weekday0Sun: number
): string {
  const lastDay = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(year, month1Based - 1, lastDay)).getUTCDay();
  const day = lastDay - ((lastDow - weekday0Sun + 7) % 7);
  return toDateKeyUTC(year, month1Based, day);
}

// Algorytm Wielkanocy (Anonymous Gregorian) -> zwraca Good Friday (piątek przed Wielkanocą)
function getGoodFridayKey(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;

  const easter = new Date(Date.UTC(year, month - 1, day));
  const goodFriday = new Date(easter.getTime() - 2 * 86400 * 1000);
  return toDateKeyUTC(
    goodFriday.getUTCFullYear(),
    goodFriday.getUTCMonth() + 1,
    goodFriday.getUTCDate()
  );
}

function observedFixedHoliday(
  year: number,
  month1Based: number,
  day: number
): string {
  const dt = new Date(Date.UTC(year, month1Based - 1, day));
  const dow = dt.getUTCDay();
  if (dow === 6) {
    const obs = new Date(dt.getTime() - 86400 * 1000);
    return toDateKeyUTC(obs.getUTCFullYear(), obs.getUTCMonth() + 1, obs.getUTCDate());
  }
  if (dow === 0) {
    const obs = new Date(dt.getTime() + 86400 * 1000);
    return toDateKeyUTC(obs.getUTCFullYear(), obs.getUTCMonth() + 1, obs.getUTCDate());
  }
  return toDateKeyUTC(year, month1Based, day);
}

// Deterministyczny kalendarz głównych świąt US / CME / NYSE (z uwzględnieniem dni obserwowanych)
function getUsMarketHoliday(dateKey: string): HolidayInfo {
  const year = Number(dateKey.slice(0, 4));
  if (!Number.isFinite(year)) {
    return { isHoliday: false, fullClose: false };
  }

  const fullClosures = new Map<string, string>([
    [toDateKeyUTC(year, 1, 1), "New Year's Day"],
    [observedFixedHoliday(year, 1, 1), "New Year's Day (Observed)"],
    [nthWeekdayOfMonthUTC(year, 1, 1, 3), "Martin Luther King Jr. Day"],
    [nthWeekdayOfMonthUTC(year, 2, 1, 3), "Washington's Birthday / Presidents' Day"],
    [getGoodFridayKey(year), "Good Friday"],
    [lastWeekdayOfMonthUTC(year, 5, 1), "Memorial Day"],
    [toDateKeyUTC(year, 6, 19), "Juneteenth National Independence Day"],
    [observedFixedHoliday(year, 6, 19), "Juneteenth (Observed)"],
    [toDateKeyUTC(year, 7, 4), "Independence Day"],
    [observedFixedHoliday(year, 7, 4), "Independence Day (Observed)"],
    [nthWeekdayOfMonthUTC(year, 9, 1, 1), "Labor Day"],
    [nthWeekdayOfMonthUTC(year, 11, 4, 4), "Thanksgiving Day"],
    [toDateKeyUTC(year, 12, 25), "Christmas Day"],
    [observedFixedHoliday(year, 12, 25), "Christmas Day (Observed)"],
  ]);

  const exactName = fullClosures.get(dateKey);
  if (exactName) {
    return {
      isHoliday: true,
      name: exactName,
      fullClose: true,
    };
  }

  // Dzień po Święcie Dziękczynienia (często skrócone godziny na CME)
  const thanksgiving = new Date(
    `${nthWeekdayOfMonthUTC(year, 11, 4, 4)}T00:00:00Z`
  );
  const dayAfterThanksgiving = new Date(thanksgiving.getTime() + 86400 * 1000);
  const blackFridayKey = toDateKeyUTC(
    dayAfterThanksgiving.getUTCFullYear(),
    dayAfterThanksgiving.getUTCMonth() + 1,
    dayAfterThanksgiving.getUTCDate()
  );
  if (dateKey === blackFridayKey) {
    return {
      isHoliday: true,
      name: "Day after Thanksgiving (Early Close)",
      fullClose: false,
      earlyCloseNote: "Możliwe skrócone godziny CME / brak pełnego NYSE",
    };
  }

  return { isHoliday: false, fullClose: false };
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
      signal: AbortSignal.timeout(3500),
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

async function getForexFactoryThisWeekUSD(
  dateKey: string
): Promise<MacroEvent[]> {
  try {
    const res = await fetch(
      "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
      {
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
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
    if (!map.has(key)) map.set(key, ev);
  }
  return Array.from(map.values()).sort((a, b) =>
    a.isoDate.localeCompare(b.isoDate)
  );
}

async function checkCmeHolidayViaLangSearch(
  dateKey: string,
  holidayName?: string
): Promise<SearchSnippet[]> {
  const apiKey = process.env.LANGSEARCH_API_KEY;
  if (!apiKey) return [];

  const year = dateKey.slice(0, 4);
  const query = holidayName
    ? `CME Group equity index futures holiday schedule ${year} ${holidayName}`
    : `CME NYSE futures holiday early close ${dateKey}`;

  try {
    const res = await fetch("https://api.langsearch.com/v1/web-search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        freshness: "noLimit",
        summary: false,
        count: 4,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });

    if (!res.ok) return [];
    const json = await res.json();
    const values: any[] = json?.data?.webPages?.value || [];

    return values.slice(0, 4).map((item) => ({
      title: String(item?.name || ""),
      url: String(item?.url || ""),
      snippet: String(item?.snippet || item?.summary || "").slice(0, 240),
    }));
  } catch {
    return [];
  }
}

function buildAvoidWindowFromEvents(
  events: MacroEvent[],
  nyOpenHour: number,
  holiday: HolidayInfo
): string {
  if (holiday.isHoliday && holiday.fullClose) {
    return `Cała sesja (${holiday.name || "Bank Holiday"})`;
  }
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

async function generateWithBudget(
  ai: GoogleGenAI,
  prompt: string,
  schema: any,
  budgetMs = 4500
): Promise<{ text: string; modelUsed: string } | null> {
  const deadline = Date.now() + budgetMs;

  for (const modelName of GEMINI_MODELS) {
    const remaining = deadline - Date.now();
    if (remaining < 900) break;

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
          timer = setTimeout(() => reject(new Error("timeout")), remaining);
        }),
      ]);
      if (response?.text) {
        return { text: cleanJsonText(response.text), modelUsed: modelName };
      }
    } catch {
      // Kolejny model w ramach pozostałego budżetu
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
      for (const d of dates) {
        await redis.del(`mnq_session:${d}`);
        await redis.del(`mnq_session:${CACHE_VERSION}:${d}`);
      }
      await redis.del("mnq_session_dates");
      return NextResponse.json({ cleared: true, deleted: dates.length });
    }

    if (mode === "settle") {
      return NextResponse.json({
        ok: true,
        mode: "settle",
        dateKey: getTodayKey(),
        updatedAt: new Date().toISOString(),
      });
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
    const cacheKey = `mnq_session:${CACHE_VERSION}:${targetKey}`;

    if (redis && !forceRefresh) {
      try {
        const cached: any = await redis.get(cacheKey);
        if (cached && cached.sessionClosePL && cached.avoidWindowPL) {
          return NextResponse.json({ ...cached, cached: true });
        }
      } catch {
        // Ignoruj błąd odczytu Redis
      }
    }

    if (isWeekend(targetKey)) {
      return NextResponse.json({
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
        cached: false,
      });
    }

    const holiday = getUsMarketHoliday(targetKey);
    const diffHours = getPlNyOffsetHours(targetKey);
    const nyOpenHour = 9 + diffHours;
    const nyCloseHour = 16 + diffHours;
    const cmeCloseHour = 17 + diffHours;

    const defaultClosePL = holiday.isHoliday
      ? holiday.fullClose
        ? `Rynek zamknięty (${holiday.name})`
        : `${holiday.earlyCloseNote || "Skrócona sesja"} (${cmeCloseHour}:00 PL)`
      : `${nyCloseHour}:00 PL (NY) / ${cmeCloseHour}:00 PL (CME MNQ)`;

    const [tvRes, ffRes, cmeRes] = await Promise.allSettled([
      getTradingViewHighImpactUSD(targetKey),
      isHistorical ? Promise.resolve([]) : getForexFactoryThisWeekUSD(targetKey),
      isHistorical || !holiday.isHoliday
        ? Promise.resolve([])
        : checkCmeHolidayViaLangSearch(targetKey, holiday.name),
    ]);

    const tvEvents = tvRes.status === "fulfilled" ? tvRes.value : [];
    const ffEvents = ffRes.status === "fulfilled" ? ffRes.value : [];
    const cmeSnippets = cmeRes.status === "fulfilled" ? cmeRes.value : [];

    const highImpactEvents = mergeHighImpactEvents(tvEvents, ffEvents);
    const majorNews = highImpactEvents.map(formatEventLine);
    const computedAvoidWindow = buildAvoidWindowFromEvents(
      highImpactEvents,
      nyOpenHour,
      holiday
    );

    const sources: string[] = [];
    if (holiday.isHoliday) sources.push(`US/CME Calendar (${holiday.name})`);
    if (tvEvents.length > 0) sources.push("TradingView Calendar (US High)");
    if (ffEvents.length > 0) sources.push("Forex Factory (USD High)");
    if (cmeSnippets.length > 0) sources.push("CME Search");
    const searchSource = sources.length
      ? sources.join(" + ")
      : isHistorical
      ? "TradingView Archive (brak High Impact USD)"
      : "TradingView/CME (brak High Impact USD)";

    const apiKey = process.env.GEMINI_API_KEY;
    let parsed: any = null;
    let modelUsed = holiday.isHoliday ? "us-holiday-calendar" : "direct-api";

    if (!isHistorical && apiKey) {
      const ai = new GoogleGenAI({ apiKey });
      const cmeText = cmeSnippets.length
        ? cmeSnippets
            .map(
              (s, i) =>
                `[${i + 1}] ${s.title}\nURL: ${s.url}\nOpis: ${s.snippet}`
            )
            .join("\n\n")
        : "- Brak dodatkowych komunikatów CME.";

      const prompt = [
        "Jesteś asystentem tradera kontraktów futures MNQ (Nasdaq 100).",
        `Data sesji: ${targetKey} (BIEŻĄCA).`,
        `Status święta US/CME/NYSE (deterministyczny): ${
          holiday.isHoliday
            ? `TAK — ${holiday.name} (fullClose=${holiday.fullClose})`
            : "NIE"
        }.`,
        "",
        "Potwierdzone wydarzenia USD HIGH IMPACT:",
        majorNews.length
          ? majorNews.map((n) => `- ${n}`).join("\n")
          : "- Brak High Impact USD w tym dniu.",
        "",
        "Wyniki CME:",
        cmeText,
        "",
        `Standardowe zamknięcie sesji: ${defaultClosePL}`,
        `Wyliczone okno do uniknięcia: ${computedAvoidWindow}`,
        "",
        "Zwróć JSON wyłącznie po polsku:",
        '1. shouldTrade: "NO" | "CAUTION" | "YES".',
        `2. sessionClosePL: string (domyślnie "${defaultClosePL}").`,
        "3. tradeVerdictTitle: krótki nagłówek 2-6 słów.",
        "4. tradeReason: 1-2 zdania podsumowania dla tradera MNQ.",
      ].join("\n");

      const schema = {
        type: Type.OBJECT,
        properties: {
          shouldTrade: { type: Type.STRING, enum: ["YES", "CAUTION", "NO"] },
          sessionClosePL: { type: Type.STRING },
          tradeVerdictTitle: { type: Type.STRING },
          tradeReason: { type: Type.STRING },
        },
        required: [
          "shouldTrade",
          "sessionClosePL",
          "tradeVerdictTitle",
          "tradeReason",
        ],
      };

      const aiResult = await generateWithBudget(ai, prompt, schema, 4500);
      if (aiResult) {
        try {
          parsed = JSON.parse(aiResult.text);
          modelUsed = aiResult.modelUsed;
        } catch {
          parsed = null;
        }
      }
    }

    const fallbackShouldTrade: "YES" | "CAUTION" | "NO" = holiday.isHoliday
      ? holiday.fullClose
        ? "NO"
        : "CAUTION"
      : highImpactEvents.length > 0
      ? "CAUTION"
      : "YES";

    const payload = {
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed: isHistorical ? "tradingview-history" : modelUsed,
      searchSource,
      verified: true,
      shouldTrade: holiday.fullClose
        ? "NO"
        : (parsed?.shouldTrade as "YES" | "CAUTION" | "NO") || fallbackShouldTrade,
      tradeVerdictTitle: holiday.fullClose
        ? `${holiday.name} — rynek zamknięty`
        : parsed?.tradeVerdictTitle ||
          (holiday.isHoliday
            ? `${holiday.name}`
            : highImpactEvents.length > 0
            ? `${highImpactEvents.length}x High Impact USD`
            : isHistorical
            ? "Archiwum (brak High Impact USD)"
            : "Standardowa sesja NY"),
      tradeReason: holiday.fullClose
        ? `Święto ${holiday.name} — pełne zamknięcie/niska płynność MNQ.`
        : parsed?.tradeReason ||
          (holiday.isHoliday
            ? `${holiday.name} — ${holiday.earlyCloseNote || "uwaga na płynność"}.`
            : highImpactEvents.length > 0
            ? `Wykryto ${highImpactEvents.length} wydarzeń High Impact dla USD.`
            : `Brak wydarzeń High Impact dla USD. Standardowa sesja MNQ (otwarcie ${nyOpenHour}:30 PL).`),
      isBankHoliday: holiday.isHoliday,
      sessionClosePL: holiday.fullClose
        ? defaultClosePL
        : parsed?.sessionClosePL || defaultClosePL,
      avoidWindowPL: computedAvoidWindow,
      majorNews,
    };

    if (redis) {
      try {
        await redis.set(
          cacheKey,
          payload,
          isHistorical ? undefined : { ex: 14400 }
        );
        await redis.sadd("mnq_session_dates", targetKey);
      } catch {
        // Ignoruj błąd zapisu Redis
      }
    }

    return NextResponse.json({ ...payload, cached: false });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Błąd podczas sprawdzania sesji MNQ." },
      { status: 500 }
    );
  }
}
