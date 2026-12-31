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

type SearchSnippet = {
  query: string;
  title: string;
  url: string;
  snippet: string;
  datePublished?: string;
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
};

// Twardy kalendarz NYSE / CME Equity Index Futures (MNQ) dla 2026 i 2027
const US_HOLIDAYS_AND_EARLY_CLOSE: Record<
  string,
  { type: "HOLIDAY" | "EARLY_CLOSE"; name: string; closePL?: string }
> = {
  // 2026
  "2026-01-01": { type: "HOLIDAY", name: "Nowy Rok (New Year's Day)" },
  "2026-01-19": { type: "HOLIDAY", name: "Dzień Martina Luthera Kinga Jr. (MLK Day)" },
  "2026-02-16": { type: "HOLIDAY", name: "Dzień Prezydentów (Presidents' Day)" },
  "2026-04-03": { type: "HOLIDAY", name: "Wielki Piątek (Good Friday)" },
  "2026-05-25": { type: "HOLIDAY", name: "Memorial Day" },
  "2026-06-19": { type: "HOLIDAY", name: "Juneteenth National Independence Day" },
  "2026-07-03": { type: "HOLIDAY", name: "Dzień Niepodległości USA (obchodzony)" },
  "2026-09-07": { type: "HOLIDAY", name: "Labor Day" },
  "2026-11-26": { type: "HOLIDAY", name: "Święto Dziękczynienia (Thanksgiving Day)" },
  "2026-11-27": { type: "EARLY_CLOSE", name: "Black Friday (Early Close)", closePL: "19:15 PL (futures MNQ) / 19:00 PL (akcje)" },
  "2026-12-24": { type: "EARLY_CLOSE", name: "Wigilia (Christmas Eve Early Close)", closePL: "19:15 PL (futures MNQ) / 19:00 PL (akcje)" },
  "2026-12-25": { type: "HOLIDAY", name: "Boże Narodzenie (Christmas Day)" },

  // 2027
  "2027-01-01": { type: "HOLIDAY", name: "Nowy Rok (New Year's Day)" },
  "2027-01-18": { type: "HOLIDAY", name: "Dzień Martina Luthera Kinga Jr. (MLK Day)" },
  "2027-02-15": { type: "HOLIDAY", name: "Dzień Prezydentów (Presidents' Day)" },
  "2027-03-26": { type: "HOLIDAY", name: "Wielki Piątek (Good Friday)" },
  "2027-05-31": { type: "HOLIDAY", name: "Memorial Day" },
  "2027-06-18": { type: "HOLIDAY", name: "Juneteenth National Independence Day (obchodzony)" },
  "2027-07-05": { type: "HOLIDAY", name: "Dzień Niepodległości USA (obchodzony)" },
  "2027-09-06": { type: "HOLIDAY", name: "Labor Day" },
  "2027-11-25": { type: "HOLIDAY", name: "Święto Dziękczynienia (Thanksgiving Day)" },
  "2027-11-26": { type: "EARLY_CLOSE", name: "Black Friday (Early Close)", closePL: "19:15 PL (futures MNQ) / 19:00 PL (akcje)" },
  "2027-12-24": { type: "HOLIDAY", name: "Boże Narodzenie (obchodzony)" },
};

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: WARSAW_TZ,
  });
}

function isWeekend(dateKey: string): boolean {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

function getTimezoneOffsetHours(dateKey: string): number {
  // Sprawdza czy PL i NY mają przesunięcie 6h (standard) czy 5h (tygodnie zmiany czasu)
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
    };
  }

  const special = US_HOLIDAYS_AND_EARLY_CLOSE[dateKey];
  if (special?.type === "HOLIDAY") {
    return {
      isBankHoliday: true,
      isEarlyClose: false,
      holidayName: special.name,
      sessionClosePL: `Zamknięte / skrócona płynność (${special.name})`,
      defaultAvoidWindowPL: "Cała sesja NY (Bank Holiday)",
      defaultVerdict: "NO",
      defaultTitle: `Bank Holiday: ${special.name}`,
      defaultReason: `Oficjalne święto w USA (${special.name}). Płynność na MNQ jest znikoma — odpuszczamy trading.`,
    };
  }

  const diffHours = getTimezoneOffsetHours(dateKey);
  const nyOpenHour = 9 + diffHours; // 09:30 ET -> 15:30 PL (lub 14:30 w tygodniu zmiany czasu)
  const nyCloseHour = 16 + diffHours; // 16:00 ET -> 22:00 PL (lub 21:00)
  const cmeCloseHour = 17 + diffHours; // 17:00 ET -> 23:00 PL (lub 22:00)

  if (special?.type === "EARLY_CLOSE") {
    return {
      isBankHoliday: true,
      isEarlyClose: true,
      holidayName: special.name,
      sessionClosePL: special.closePL || `${nyCloseHour - 3}:00 PL (early close)`,
      defaultAvoidWindowPL: `Po ${nyCloseHour - 3}:00 PL (early close)`,
      defaultVerdict: "CAUTION",
      defaultTitle: `Skrócona sesja: ${special.name}`,
      defaultReason: `${special.name}. Giełda kończy wcześniej i po południu płynność szybko spada.`,
    };
  }

  return {
    isBankHoliday: false,
    isEarlyClose: false,
    sessionClosePL: `${nyCloseHour}:00 PL (NY cash) / ${cmeCloseHour}:00 PL (futures MNQ)`,
    defaultAvoidWindowPL: `${nyOpenHour}:30–${nyOpenHour}:45 PL (otwarcie NY)`,
    defaultVerdict: "YES",
    defaultTitle: "Standardowa sesja NY",
    defaultReason: `Brak święta giełdowego w USA. Standardowe godziny handlu MNQ (otwarcie sesji NY o ${nyOpenHour}:30 PL).`,
  };
}

function cleanJsonText(raw: string): string {
  return raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

async function generateWithTimeout(
  ai: GoogleGenAI,
  modelName: string,
  prompt: string,
  schema: any,
  timeoutMs = 7000
): Promise<string> {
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
        timer = setTimeout(
          () => reject(new Error(`Timeout modelu ${modelName}`)),
          timeoutMs
        );
      }),
    ]);

    if (!response?.text) {
      throw new Error(`Model ${modelName} zwrócił pustą odpowiedź.`);
    }
    return cleanJsonText(response.text);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function generateWithFallback(
  ai: GoogleGenAI,
  prompt: string,
  schema: any
): Promise<{ text: string; modelUsed: string } | null> {
  for (const modelName of GEMINI_MODELS) {
    try {
      const text = await generateWithTimeout(ai, modelName, prompt, schema, 7000);
      return { text, modelUsed: modelName };
    } catch {
      // Kolejny model
    }
  }
  return null;
}

async function searchLangSearchQuery(
  apiKey: string,
  query: string,
  freshness: "oneDay" | "oneWeek" | "noLimit" = "oneWeek"
): Promise<SearchSnippet[]> {
  try {
    const res = await fetch("[https://api.langsearch.com/v1/web-search](https://api.langsearch.com/v1/web-search)", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        freshness,
        summary: false,
        count: 6,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) return [];
    const json = await res.json();
    const values: any[] = json?.data?.webPages?.value || [];

    return values.slice(0, 6).map((item) => ({
      query,
      title: String(item?.name || ""),
      url: String(item?.url || ""),
      snippet: String(item?.snippet || item?.summary || "").slice(0, 280),
      datePublished: item?.datePublished ? String(item.datePublished) : undefined,
    }));
  } catch {
    return [];
  }
}

async function getLangSearchContext(
  targetKey: string,
  isHistorical: boolean
): Promise<{ results: SearchSnippet[]; used: boolean }> {
  const apiKey = process.env.LANGSEARCH_API_KEY;
  if (!apiKey) return { results: [], used: false };

  const freshness: "oneDay" | "oneWeek" | "noLimit" = isHistorical
    ? "noLimit"
    : "oneWeek";

  const [macroRes, fedRes] = await Promise.all([
    searchLangSearchQuery(
      apiKey,
      `US economic calendar CPI PPI NFP PCE FOMC ${targetKey}`,
      freshness
    ),
    searchLangSearchQuery(
      apiKey,
      `Nasdaq futures stock market news Fed Powell ${targetKey}`,
      freshness
    ),
  ]);

  const dedup = new Map<string, SearchSnippet>();
  for (const r of [...macroRes, ...fedRes]) {
    const key = r.url || `${r.title}:${r.snippet.slice(0, 40)}`;
    if (!dedup.has(key)) dedup.set(key, r);
  }

  const results = Array.from(dedup.values()).slice(0, 10);
  return { results, used: results.length > 0 };
}

async function getHeadlines() {
  const headlines: string[] = [];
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
          if (item.title) headlines.push(item.title);
        }
      } catch {
        // Ignoruj niedostępny feed
      }
    })
  );
  return headlines.slice(0, 10);
}

export async function GET(req: NextRequest) {
  try {
    const mode = req.nextUrl.searchParams.get("mode");
    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
    const isCron = req.nextUrl.searchParams.get("cron") === "1";

    if (isCron) {
      const cronSecret = process.env.CRON_SECRET;
      if (cronSecret) {
        const auth = req.headers.get("authorization");
        if (auth !== `Bearer ${cronSecret}`) {
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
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
        await redis.del("mnq_session:" + d);
      }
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

    // 1. Zawsze wyliczamy twardą bazę kalendarzową (zero pustych pól)
    const cal = getDeterministicCalendar(targetKey);

    // 2. Jeśli weekend lub pełny Bank Holiday -> od razu pewna odpowiedź
    if (cal.isBankHoliday && !cal.isEarlyClose) {
      const holidayPayload = {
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
        await redis.set(cacheKey, holidayPayload, isHistorical ? undefined : { ex: 21600 });
        await redis.sadd("mnq_session_dates", targetKey);
      }
      return NextResponse.json({ ...holidayPayload, cached: false });
    }

    // 3. Pobieramy newsy z LangSearch + RSS
    const [langSearch, headlines] = await Promise.all([
      getLangSearchContext(targetKey, isHistorical),
      !isHistorical ? getHeadlines() : Promise.resolve([]),
    ]);

    const rawText = [
      ...langSearch.results.map((r) => `${r.title} ${r.snippet}`),
      ...headlines,
    ].join(" ");
    const hasHighImpact =
      /\b(CPI|PPI|FOMC|NFP|PCE|PAYROLLS|POWELL|RATE DECISION)\b/i.test(rawText);

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const fallback = {
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "calendar+search",
        searchSource: langSearch.used ? "Kalendarz CME + LangSearch" : "Kalendarz CME",
        verified: true,
        shouldTrade: hasHighImpact ? "CAUTION" : cal.defaultVerdict,
        tradeVerdictTitle: hasHighImpact
          ? "Uwaga na dane makro"
          : cal.defaultTitle,
        tradeReason: cal.defaultReason,
        isBankHoliday: cal.isBankHoliday,
        sessionClosePL: cal.sessionClosePL,
        avoidWindowPL: cal.defaultAvoidWindowPL,
        majorNews: langSearch.results.slice(0, 5).map((r) => r.title),
      };
      return NextResponse.json({ ...fallback, cached: false });
    }

    const ai = new GoogleGenAI({ apiKey });

    const searchText = langSearch.results.length
      ? langSearch.results
          .map(
            (r, idx) =>
              `[${idx + 1}] ${r.title}${r.datePublished ? ` (${r.datePublished})` : ""}\nOpis: ${r.snippet}`
          )
          .join("\n\n")
      : "- Brak dodatkowych wyników z wyszukiwarki";

    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Micro E-mini Nasdaq 100).",
      `Data sesji: ${targetKey} (${isHistorical ? "DANE HISTORYCZNE" : "DANE BIEŻĄCE"}).`,
      `Twarde dane kalendarzowe (NIE zmieniaj ich, jeśli źródła nie mówią inaczej):`,
      `- Zamknięcie sesji: ${cal.sessionClosePL}`,
      `- Domyślne okno do uniknięcia: ${cal.defaultAvoidWindowPL}`,
      `- Status święta: ${cal.isBankHoliday ? `TAK (${cal.holidayName})` : "NIE"}`,
      "",
      "Zadanie: na podstawie poniższych wyników z LangSearch i RSS wypisz wszystkie istotne newsy/odczyty makro na ten dzień (CPI, PPI, NFP, PCE, FOMC, Powell, wyniki gigantów tech).",
      "Jeśli w źródłach jest konkretna godzina odczytu makro — podaj konkretne okno czasu PL w avoidWindowPL (np. '14:25–14:45 PL (CPI)' lub '19:55–20:30 PL (FOMC)').",
      `Jeśli nie ma konkretnej godziny makro, wpisz dokładnie: "${cal.defaultAvoidWindowPL}".`,
      "Nigdy nie pisz 'brak potwierdzenia' ani 'nie wiem'.",
      "",
      "Wyniki LangSearch:",
      searchText,
      "",
      "Nagłówki RSS:",
      headlines.length ? headlines.map((h) => "- " + h).join("\n") : "- Brak RSS",
      "",
      "Zwróć JSON wyłącznie po polsku:",
      '1. shouldTrade: "YES" | "CAUTION" | "NO".',
      "2. tradeVerdictTitle: krótki nagłówek 2-6 słów.",
      "3. tradeReason: 1-2 zdania konkretnej oceny warunków na sesję.",
      "4. avoidWindowPL: konkretne okno godzinowe PL (np. '14:25–14:45 PL (CPI)' albo domyślne okno otwarcia NY).",
      "5. majorNews: tablica krótkich, konkretnych newsów/odczytów z tego dnia.",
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
      required: [
        "shouldTrade",
        "tradeVerdictTitle",
        "tradeReason",
        "avoidWindowPL",
        "majorNews",
      ],
    };

    const aiResult = await generateWithFallback(ai, prompt, schema);

    if (!aiResult) {
      const fallback = {
        dateKey: targetKey,
        updatedAt: new Date().toISOString(),
        modelUsed: "calendar-fallback",
        searchSource: langSearch.used
          ? "Kalendarz CME + LangSearch"
          : "Kalendarz CME",
        verified: true,
        shouldTrade: hasHighImpact ? "CAUTION" : cal.defaultVerdict,
        tradeVerdictTitle: hasHighImpact
          ? "Uwaga na dane makro"
          : cal.defaultTitle,
        tradeReason: cal.defaultReason,
        isBankHoliday: cal.isBankHoliday,
        sessionClosePL: cal.sessionClosePL,
        avoidWindowPL: cal.defaultAvoidWindowPL,
        majorNews: langSearch.results.slice(0, 5).map((r) => r.title),
      };
      return NextResponse.json({ ...fallback, cached: false });
    }

    const parsed = JSON.parse(aiResult.text);
    const payload = {
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed: aiResult.modelUsed,
      searchSource: langSearch.used
        ? headlines.length
          ? "Kalendarz CME + LangSearch + RSS"
          : "Kalendarz CME + LangSearch"
        : headlines.length
        ? "Kalendarz CME + RSS"
        : "Kalendarz CME",
      verified: true,
      shouldTrade: cal.isEarlyClose && parsed.shouldTrade === "YES"
        ? "CAUTION"
        : parsed.shouldTrade,
      tradeVerdictTitle: parsed.tradeVerdictTitle || cal.defaultTitle,
      tradeReason: parsed.tradeReason || cal.defaultReason,
      isBankHoliday: cal.isBankHoliday,
      sessionClosePL: cal.sessionClosePL,
      avoidWindowPL: parsed.avoidWindowPL || cal.defaultAvoidWindowPL,
      majorNews:
        Array.isArray(parsed.majorNews) && parsed.majorNews.length > 0
          ? parsed.majorNews
          : langSearch.results.slice(0, 4).map((r) => r.title),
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
