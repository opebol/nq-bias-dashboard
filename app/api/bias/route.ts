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

const DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash"];

const KNOWN_MACRO_EVENTS: Record<string, string[]> = {
  "2026-12-09": [
    "20:00 PL (14:00 ET) — FOMC / Decyzja Fed ws. stóp procentowych",
  ],
  "2026-12-10": ["14:30 PL (08:30 ET) — Initial Jobless Claims"],
};

const WARSAW_TZ = "Europe/Warsaw";

type SearchSnippet = {
  query: string;
  title: string;
  url: string;
  snippet: string;
  datePublished?: string;
};

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: WARSAW_TZ,
  });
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
  timeoutMs = 9000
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
): Promise<{ text: string; modelUsed: string }> {
  let lastError: any = null;

  for (const [index, modelName] of DEFAULT_MODELS.entries()) {
    const timeoutMs = index === 0 ? 9000 : 8000;
    try {
      const text = await generateWithTimeout(
        ai,
        modelName,
        prompt,
        schema,
        timeoutMs
      );
      return { text, modelUsed: modelName };
    } catch (err: any) {
      lastError = err;
    }
  }

  throw lastError || new Error("Żaden model AI nie odpowiedział na czas.");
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
        count: 5,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });

    if (!res.ok) return [];
    const json = await res.json();
    const values: any[] = json?.data?.webPages?.value || [];

    return values.slice(0, 5).map((item) => ({
      query,
      title: String(item?.name || ""),
      url: String(item?.url || ""),
      snippet: String(item?.snippet || item?.summary || "").slice(0, 260),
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
  if (!apiKey) {
    return { results: [], used: false };
  }

  const freshness: "oneDay" | "oneWeek" | "noLimit" = isHistorical
    ? "noLimit"
    : "oneWeek";

  const query = `CME Nasdaq MNQ trading hours US bank holiday early close CPI PPI FOMC NFP ${targetKey}`;
  const results = await searchLangSearchQuery(apiKey, query, freshness);

  return {
    results,
    used: results.length > 0,
  };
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

    if (redis) {
      const cached: any = await redis.get(cacheKey);
      if (cached) {
        const known = KNOWN_MACRO_EVENTS[targetKey] || [];
        const mergedNews = Array.from(
          new Set([...known, ...(cached.majorNews || [])])
        );
        return NextResponse.json({
          ...cached,
          majorNews: mergedNews,
          cached: true,
        });
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "Brak GEMINI_API_KEY na serwerze." },
        { status: 500 }
      );
    }

    const langSearch = await getLangSearchContext(targetKey, isHistorical);
    const headlines =
      !isHistorical && langSearch.results.length < 3
        ? await getHeadlines()
        : [];

    const knownEvents = KNOWN_MACRO_EVENTS[targetKey] || [];
    const ai = new GoogleGenAI({ apiKey });

    const searchText = langSearch.results.length
      ? langSearch.results
          .map(
            (r, idx) =>
              `[${idx + 1}] ${r.title}${
                r.datePublished ? ` (${r.datePublished})` : ""
              }\nURL: ${r.url}\nOpis: ${r.snippet}`
          )
          .join("\n\n")
      : "- Brak wyników z LangSearch";

    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Micro E-mini Nasdaq 100).",
      `Sprawdź warunki sesji i ryzyka kalendarzowe na dzień: ${targetKey}.`,
      "Bazuj na wynikach LangSearch, znanych wydarzeniach oraz nagłówkach RSS. Nie zmyślaj godzin ani świąt.",
      "",
      "Znane wydarzenia makro na ten dzień (MUSISZ je uwzględnić w majorNews):",
      knownEvents.length ? JSON.stringify(knownEvents) : "[]",
      "",
      "Wyniki wyszukiwania LangSearch:",
      searchText,
      "",
      "Nagłówki RSS (pomocniczo):",
      headlines.length ? headlines.map((h) => "- " + h).join("\n") : "- Brak RSS",
      "",
      "Zasady odpowiedzi (WYŁĄCZNIE po polsku, krótko i konkretnie):",
      '1. shouldTrade: "YES" | "CAUTION" | "NO".',
      '2. tradeVerdictTitle: krótki nagłówek 2-5 słów.',
      "3. tradeReason: 1-2 konkretne zdania, DLACZEGO i jak się zachować.",
      "4. isBankHoliday: true jeśli w USA jest święto bankowe / skrócona sesja.",
      '5. sessionClosePL: godzina zamknięcia sesji MNQ w czasie PL (np. "23:00 PL (Standardowo)" lub "19:15 PL (Wczesne zamknięcie)").',
      '6. avoidWindowPL: kiedy odpuścić trading (np. "14:15–14:45 PL (CPI)", "Po 18:00 PL", "Brak — standardowe godziny").',
      '7. majorNews: tablica stringów z kluczowymi publikacjami makro i godziną (np. "14:30 PL (08:30 ET) — CPI r/r").',
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        shouldTrade: {
          type: Type.STRING,
          enum: ["YES", "CAUTION", "NO"],
        },
        tradeVerdictTitle: { type: Type.STRING },
        tradeReason: { type: Type.STRING },
        isBankHoliday: { type: Type.BOOLEAN },
        sessionClosePL: { type: Type.STRING },
        avoidWindowPL: { type: Type.STRING },
        majorNews: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: [
        "shouldTrade",
        "tradeVerdictTitle",
        "tradeReason",
        "isBankHoliday",
        "sessionClosePL",
        "avoidWindowPL",
        "majorNews",
      ],
    };

    const { text: rawText, modelUsed } = await generateWithFallback(
      ai,
      prompt,
      schema
    );
    const parsed = JSON.parse(rawText);

    const mergedNews = Array.from(
      new Set([...knownEvents, ...(parsed.majorNews || [])])
    );

    const payload = {
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed,
      searchSource: langSearch.used
        ? headlines.length
          ? "LangSearch + RSS"
          : "LangSearch"
        : "RSS",
      shouldTrade: parsed.shouldTrade,
      tradeVerdictTitle: parsed.tradeVerdictTitle,
      tradeReason: parsed.tradeReason,
      isBankHoliday: Boolean(parsed.isBankHoliday),
      sessionClosePL: parsed.sessionClosePL || "23:00 PL (Standardowo)",
      avoidWindowPL: parsed.avoidWindowPL || "Brak — standardowe godziny",
      majorNews: mergedNews,
    };

    if (redis) {
      await redis.set(
        cacheKey,
        payload,
        isHistorical ? undefined : { ex: 43200 }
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
