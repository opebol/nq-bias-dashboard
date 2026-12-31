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

const GEMINI_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];

const WARSAW_TZ = "Europe/Warsaw";

const EN_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

type SearchSnippet = {
  title: string;
  url: string;
  snippet: string;
  datePublished?: string;
};

type FFEvent = {
  title: string;
  country: string;
  date: string;
  impact: string;
  forecast?: string;
  previous?: string;
};

type MarketCalendarEntry = {
  isBankHoliday: boolean;
  isEarlyClose: boolean;
  holidayName?: string;
  sessionClosePL: string;
  defaultAvoidWindowPL: string;
  defaultVerdict: "YES" | "CAUTION" | "NO";
  defaultTitle: string;
  defaultReason: string;
  diffHours: number;
  nyOpenHour: number;
};

// 1. TWARDY KALENDARZ ŚWIĄT I EARLY CLOSE NYSE / CME (MNQ) 2026-2027
const US_HOLIDAYS_AND_EARLY_CLOSE: Record<
  string,
  { type: "HOLIDAY" | "EARLY_CLOSE"; name: string; closePL?: string }
> = {
  // 2026
  "2026-01-01": { type: "HOLIDAY", name: "New Year's Day (Nowy Rok)" },
  "2026-01-19": { type: "HOLIDAY", name: "Martin Luther King Jr. Day" },
  "2026-02-16": { type: "HOLIDAY", name: "Presidents' Day" },
  "2026-04-03": { type: "HOLIDAY", name: "Good Friday (Wielki Piątek)" },
  "2026-05-25": { type: "HOLIDAY", name: "Memorial Day" },
  "2026-06-19": { type: "HOLIDAY", name: "Juneteenth" },
  "2026-07-03": { type: "HOLIDAY", name: "Independence Day (obchodzony)" },
  "2026-09-07": { type: "HOLIDAY", name: "Labor Day" },
  "2026-11-26": { type: "HOLIDAY", name: "Thanksgiving Day" },
  "2026-11-27": {
    type: "EARLY_CLOSE",
    name: "Black Friday (Early Close)",
    closePL: "19:15 PL (futures MNQ) / 19:00 PL (akcje)",
  },
  "2026-12-24": {
    type: "EARLY_CLOSE",
    name: "Christmas Eve (Early Close)",
    closePL: "19:15 PL (futures MNQ) / 19:00 PL (akcje)",
  },
  "2026-12-25": { type: "HOLIDAY", name: "Christmas Day (Boże Narodzenie)" },

  // 2027
  "2027-01-01": { type: "HOLIDAY", name: "New Year's Day (Nowy Rok)" },
  "2027-01-18": { type: "HOLIDAY", name: "Martin Luther King Jr. Day" },
  "2027-02-15": { type: "HOLIDAY", name: "Presidents' Day" },
  "2027-03-26": { type: "HOLIDAY", name: "Good Friday (Wielki Piątek)" },
  "2027-05-31": { type: "HOLIDAY", name: "Memorial Day" },
  "2027-06-18": { type: "HOLIDAY", name: "Juneteenth (obchodzony)" },
  "2027-07-05": { type: "HOLIDAY", name: "Independence Day (obchodzony)" },
  "2027-09-06": { type: "HOLIDAY", name: "Labor Day" },
  "2027-11-25": { type: "HOLIDAY", name: "Thanksgiving Day" },
  "2027-11-26": {
    type: "EARLY_CLOSE",
    name: "Black Friday (Early Close)",
    closePL: "19:15 PL (futures MNQ) / 19:00 PL (akcje)",
  },
  "2027-12-24": { type: "HOLIDAY", name: "Christmas Day (obchodzony)" },
};

// 2. OFICJALNE DATY DECYZJI FOMC 2026 (drugi dzień posiedzenia, 14:00 ET)
const FOMC_DATES_2026 = new Set([
  "2026-01-28",
  "2026-03-18",
  "2026-04-29",
  "2026-06-17",
  "2026-07-29",
  "2026-09-16",
  "2026-10-28",
  "2026-12-09",
]);

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: WARSAW_TZ });
}

function pad2(n: number) {
  return n < 10 ? "0" + n : String(n);
}

function isWeekend(dateKey: string): boolean {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

function isFirstFridayOfMonth(dateKey: string): boolean {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 5 && d >= 1 && d <= 7;
}

function getTimezoneOffsetHours(dateKey: string): number {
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

function getDeterministicCalendar(dateKey: string): MarketCalendarEntry {
  const diffHours = getTimezoneOffsetHours(dateKey);
  const nyOpenHour = 9 + diffHours;
  const nyCloseHour = 16 + diffHours;
  const cmeCloseHour = 17 + diffHours;

  if (isWeekend(dateKey)) {
    return {
      isBankHoliday: true,
      isEarlyClose: false,
      holidayName: "Weekend",
      sessionClosePL: "Rynek zamknięty (weekend)",
      defaultAvoidWindowPL: "Cały dzień (brak sesji)",
      defaultVerdict: "NO",
      defaultTitle: "Weekend — rynek zamknięty",
      defaultReason: "W soboty i niedziele kontrakty futures MNQ są zamknięte.",
      diffHours,
      nyOpenHour,
    };
  }

  const special = US_HOLIDAYS_AND_EARLY_CLOSE[dateKey];
  if (special?.type === "HOLIDAY") {
    return {
      isBankHoliday: true,
      isEarlyClose: false,
      holidayName: special.name,
      sessionClosePL: `Zamknięte / brak pełnej sesji (${special.name})`,
      defaultAvoidWindowPL: "Cała sesja NY (Bank Holiday)",
      defaultVerdict: "NO",
      defaultTitle: `Bank Holiday: ${special.name}`,
      defaultReason: `Oficjalne święto NYSE/CME (${special.name}). Płynność na MNQ jest znikoma — odpuszczamy trading.`,
      diffHours,
      nyOpenHour,
    };
  }

  if (special?.type === "EARLY_CLOSE") {
    return {
      isBankHoliday: true,
      isEarlyClose: true,
      holidayName: special.name,
      sessionClosePL: special.closePL || `${nyCloseHour - 3}:00 PL (early close)`,
      defaultAvoidWindowPL: `Po ${nyCloseHour - 3}:00 PL (early close)`,
      defaultVerdict: "CAUTION",
      defaultTitle: `Skrócona sesja: ${special.name}`,
      defaultReason: `${special.name}. Giełda kończy wcześniej, po południu płynność gwałtownie spada.`,
      diffHours,
      nyOpenHour,
    };
  }

  return {
    isBankHoliday: false,
    isEarlyClose: false,
    sessionClosePL: `${nyCloseHour}:00 PL (NY cash) / ${cmeCloseHour}:00 PL (futures MNQ)`,
    defaultAvoidWindowPL: `${nyOpenHour}:30–${nyOpenHour}:45 PL (otwarcie NY)`,
    defaultVerdict: "YES",
    defaultTitle: "Standardowa sesja NY",
    defaultReason: `Brak święta giełdowego NYSE/CME. Standardowe godziny handlu MNQ (otwarcie NY o ${nyOpenHour}:30 PL).`,
    diffHours,
    nyOpenHour,
  };
}

function getDeterministicMacroEvents(
  dateKey: string,
  diffHours: number
): { events: string[]; avoidWindowPL: string | null } {
  const events: string[] = [];
  let avoidWindowPL: string | null = null;

  // FOMC 14:00 ET -> np. 20:00 PL (albo 19:00 PL przy różnicy 5h)
  if (FOMC_DATES_2026.has(dateKey)) {
    const h = 14 + diffHours;
    events.push(`${pad2(h)}:00 PL [HIGH] FOMC Rate Decision & Statement`);
    events.push(`${pad2(h)}:30 PL [HIGH] Konferencja prasowa Fed Chair`);
    avoidWindowPL = `${pad2(h - 1)}:55–${pad2(h + 1)}:00 PL (FOMC)`;
  }

  // NFP — pierwszy piątek miesiąca, 08:30 ET -> np. 14:30 PL (albo 13:30 PL)
  if (isFirstFridayOfMonth(dateKey) && !US_HOLIDAYS_AND_EARLY_CLOSE[dateKey]) {
    const h = 8 + diffHours;
    events.push(`${pad2(h)}:30 PL [HIGH] Non-Farm Payrolls (NFP) & Unemployment Rate`);
    if (!avoidWindowPL) {
      avoidWindowPL = `${pad2(h)}:25–${pad2(h)}:45 PL (NFP)`;
    }
  }

  return { events, avoidWindowPL };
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

async function getForexFactoryThisWeek(targetKey: string): Promise<string[]> {
  try {
    const res = await fetch(
      "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
      {
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; NQBiasDashboard/2.0)",
        },
      }
    );
    if (!res.ok) return [];
    const items = (await res.json()) as FFEvent[];
    if (!Array.isArray(items)) return [];

    return items
      .filter((ev) => {
        if (!ev || ev.country !== "USD") return false;
        const impact = String(ev.impact || "").toLowerCase();
        if (impact !== "high" && impact !== "medium") return false;
        if (/bank holiday/i.test(String(ev.title || ""))) return false;
        return isoToWarsawDateKey(ev.date) === targetKey;
      })
      .map((ev) => {
        const timePL = formatToWarsawTime(ev.date);
        const tag = ev.impact === "High" ? "[HIGH]" : "[MED]";
        return `${timePL ? `${timePL} PL ` : ""}${tag} ${ev.title}${ ev.forecast ? ` (prog: ${ev.forecast})` : ""
        }`;
      });
  } catch {
    return [];
  }
}

function formatReadableEnglishDate(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  return `${EN_MONTHS[(m || 1) - 1]} ${d}, ${y}`;
}

async function getLangSearchContext(
  targetKey: string,
  isHistorical: boolean
): Promise<SearchSnippet[]> {
  const apiKey = process.env.LANGSEARCH_API_KEY;
  if (!apiKey) return [];

  const readableDate = formatReadableEnglishDate(targetKey);
  const freshness = isHistorical ? "noLimit" : "oneWeek";

  const queries = [
    `"${readableDate}" US economic calendar CPI PPI PCE NFP FOMC`,
    `US stock market news "${readableDate}" Nasdaq Fed Powell`,
  ];

  const results: SearchSnippet[] = [];
  await Promise.all(
    queries.map(async (query) => {
      try {
        const res = await fetch("https://api.langsearch.com/v1/web-search", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query, freshness, summary: false, count: 5 }),
          cache: "no-store",
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) return;
        const json = await res.json();
        const values: any[] = json?.data?.webPages?.value || [];
        for (const item of values.slice(0, 5)) {
          results.push({
            title: String(item?.name || ""),
            url: String(item?.url || ""),
            snippet: String(item?.snippet || item?.summary || "").slice(0, 260),
            datePublished: item?.datePublished ? String(item.datePublished) : undefined,
          });
        }
      } catch {
        // Ignoruj pojedynczy timeout
      }
    })
  );

  const dedup = new Map<string, SearchSnippet>();
  for (const r of results) {
    const key = r.url || r.title;
    if (key && !dedup.has(key)) dedup.set(key, r);
  }
  return Array.from(dedup.values()).slice(0, 8);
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
          timer = setTimeout(() => reject(new Error("timeout")), 7500);
        }),
      ]);
      if (response?.text) {
        return { text: cleanJsonText(response.text), modelUsed: modelName };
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
        return NextResponse.json({ error: "Brak Redis." }, { status: 500 });
      }
      const dates = ((await redis.smembers("mnq_session_dates")) || []) as string[];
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
      if (cached && cached.sessionClosePL && cached.avoidWindowPL && cached.v === 2) {
        return NextResponse.json({ ...cached, cached: true });
      }
    }

    // 1. Twarda baza NYSE / CME
    const cal = getDeterministicCalendar(targetKey);
    const detMacro = getDeterministicMacroEvents(targetKey, cal.diffHours);

    if (cal.isBankHoliday && !cal.isEarlyClose) {
      const payload = {
        v: 2,
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "deterministic-calendar",
        searchSource: "Kalendarz NYSE / CME",
        verified: true,
        shouldTrade: cal.defaultVerdict,
        tradeVerdictTitle: cal.defaultTitle,
        tradeReason: cal.defaultReason,
        isBankHoliday: true,
        sessionClosePL: cal.sessionClosePL,
        avoidWindowPL: cal.defaultAvoidWindowPL,
        majorNews: cal.holidayName ? [cal.holidayName] : [],
      };
      if (redis) {
        await redis.set(cacheKey, payload, isHistorical ? undefined : { ex: 21600 });
        await redis.sadd("mnq_session_dates", targetKey);
      }
      return NextResponse.json({ ...payload, cached: false });
    }

    // 2. Zbieramy źródła równolegle (FF JSON dla tego tygodnia + LangSearch z pełną datą EN)
    const [ffEvents, searchSnippets] = await Promise.all([
      getForexFactoryThisWeek(targetKey),
      getLangSearchContext(targetKey, isHistorical),
    ]);

    const combinedEvents = Array.from(new Set([...detMacro.events, ...ffEvents]));
    const sources = ["NYSE/CME"];
    if (detMacro.events.length > 0) sources.push("FOMC/NFP");
    if (ffEvents.length > 0) sources.push("Forex Factory");
    if (searchSnippets.length > 0) sources.push("LangSearch");
    const searchSource = sources.join(" + ");

    const baseAvoid = detMacro.avoidWindowPL || cal.defaultAvoidWindowPL;
    const hasHigh = combinedEvents.some((e) => e.includes("[HIGH]"));

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const payload = {
        v: 2,
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "no-gemini-fallback",
        searchSource,
        verified: true,
        shouldTrade: hasHigh || cal.isEarlyClose ? "CAUTION" : cal.defaultVerdict,
        tradeVerdictTitle: hasHigh ? "Uwaga na dane makro High Impact" : cal.defaultTitle,
        tradeReason: cal.defaultReason,
        isBankHoliday: cal.isBankHoliday,
        sessionClosePL: cal.sessionClosePL,
        avoidWindowPL: baseAvoid,
        majorNews:
          combinedEvents.length > 0
            ? combinedEvents
            : searchSnippets.slice(0, 4).map((s) => s.title),
      };
      return NextResponse.json({ ...payload, cached: false });
    }

    const ai = new GoogleGenAI({ apiKey });
    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Micro E-mini Nasdaq 100).",
      `Data sesji: ${targetKey} (${formatReadableEnglishDate(targetKey)}) [${isHistorical ? "HISTORIA" : "DZISIAJ"}].`,
      "",
      "Twarde dane sesji (NIE zmieniaj święta ani zamknięcia sesji):",
      `- Bank Holiday NYSE/CME: ${cal.isBankHoliday ? `TAK (${cal.holidayName})` : "NIE"}`,
      `- Zamknięcie sesji: ${cal.sessionClosePL}`,
      `- Domyślne okno do uniknięcia: ${baseAvoid}`,
      "",
      "Potwierdzone wydarzenia makro (FOMC/NFP/Forex Factory):",
      combinedEvents.length ? combinedEvents.map((e) => `- ${e}`).join("\n") : "- Brak",
      "",
      "Wyniki LangSearch dla tej daty:",
      searchSnippets.length
        ? searchSnippets.map((s, i) => `[${i + 1}] ${s.title}\n${s.snippet}`).join("\n\n")
        : "- Brak",
      "",
      "Zwróć JSON po polsku:",
      '1. shouldTrade: "YES" | "CAUTION" | "NO" (jeśli jest HIGH impact makro typu CPI/PPI/NFP/PCE/FOMC -> CAUTION).',
      "2. tradeVerdictTitle: krótki tytuł 2-6 słów.",
      "3. tradeReason: 1-2 konkretne zdania dla tradera MNQ.",
      `4. avoidWindowPL: konkretne okno godzinowe PL (np. '14:25–14:45 PL (CPI)' albo '19:55–20:30 PL (FOMC)'). Jeśli brak konkretnej godziny odczytu -> wpisz dokładnie "${baseAvoid}".`,
      "5. majorNews: lista realnych wydarzeń makro USD i najważniejszych newsów z tej daty (ignoruj 'Bank Holiday' z FF).",
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        shouldTrade: { type: Type.STRING, enum: ["YES", "CAUTION", "NO"] },
        tradeVerdictTitle: { type: Type.STRING },
        tradeReason: { type: Type.STRING },
        avoidWindowPL: { type: Type.STRING },
        majorNews: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ["shouldTrade", "tradeVerdictTitle", "tradeReason", "avoidWindowPL", "majorNews"],
    };

    const aiResult = await generateWithFallback(ai, prompt, schema);
    if (!aiResult) {
      const payload = {
        v: 2,
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "gemini-timeout-fallback",
        searchSource,
        verified: true,
        shouldTrade: hasHigh || cal.isEarlyClose ? "CAUTION" : cal.defaultVerdict,
        tradeVerdictTitle: hasHigh ? "Uwaga na dane makro High Impact" : cal.defaultTitle,
        tradeReason: cal.defaultReason,
        isBankHoliday: cal.isBankHoliday,
        sessionClosePL: cal.sessionClosePL,
        avoidWindowPL: baseAvoid,
        majorNews:
          combinedEvents.length > 0
            ? combinedEvents
            : searchSnippets.slice(0, 4).map((s) => s.title),
      };
      return NextResponse.json({ ...payload, cached: false });
    }

    const parsed = JSON.parse(aiResult.text);
    const finalNews = Array.from(
      new Set([
        ...combinedEvents,
        ...(Array.isArray(parsed.majorNews) ? parsed.majorNews : []),
      ])
    ).slice(0, 10);

    const payload = {
      v: 2,
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed: aiResult.modelUsed,
      searchSource,
      verified: true,
      shouldTrade:
        hasHigh || cal.isEarlyClose
          ? parsed.shouldTrade === "NO"
            ? "NO"
            : "CAUTION"
          : parsed.shouldTrade,
      tradeVerdictTitle: parsed.tradeVerdictTitle || cal.defaultTitle,
      tradeReason: parsed.tradeReason || cal.defaultReason,
      isBankHoliday: cal.isBankHoliday,
      sessionClosePL: cal.sessionClosePL,
      avoidWindowPL: parsed.avoidWindowPL || baseAvoid,
      majorNews: finalNews,
    };

    if (redis) {
      await redis.set(cacheKey, payload, isHistorical ? undefined : { ex: 21600 });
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
