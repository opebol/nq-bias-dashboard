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
        count: 5,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
    });

    if (!res.ok) return [];
    const json = await res.json();
    const values: any[] = json?.data?.webPages?.value || [];

    return values.slice(0, 5).map((item) => ({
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
  if (!apiKey) {
    return { results: [], used: false };
  }

  const freshness: "oneDay" | "oneWeek" | "noLimit" = isHistorical
    ? "noLimit"
    : "oneWeek";

  const [hoursRes, macroRes] = await Promise.all([
    searchLangSearchQuery(
      apiKey,
      `CME equity futures trading hours early close bank holiday ${targetKey}`,
      freshness
    ),
    searchLangSearchQuery(
      apiKey,
      `US economic calendar CPI PPI FOMC NFP Fed ${targetKey}`,
      freshness
    ),
  ]);

  const dedup = new Map<string, SearchSnippet>();
  for (const r of [...hoursRes, ...macroRes]) {
    const key = r.url || `${r.title}:${r.snippet.slice(0, 40)}`;
    if (!dedup.has(key)) dedup.set(key, r);
  }

  const results = Array.from(dedup.values()).slice(0, 8);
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

function buildFallbackPayload(
  targetKey: string,
  isHistorical: boolean,
  langSearch: { results: SearchSnippet[]; used: boolean },
  headlines: string[]
) {
  const rawText = [
    ...langSearch.results.map((r) => `${r.title} ${r.snippet}`),
    ...headlines,
  ].join(" ");

  const hasHolidayMention = /\b(bank holiday|market closed|holiday)\b/i.test(rawText);
  const hasEarlyCloseMention = /\b(early close|half day|shortened session)\b/i.test(rawText);
  const hasMacroMention = /\b(CPI|PPI|FOMC|NFP|PAYROLLS|POWELL)\b/i.test(rawText);

  return {
    dateKey: targetKey,
    updatedAt: new Date().toISOString(),
    modelUsed: "fallback-no-ai",
    searchSource: langSearch.used
      ? "LangSearch (bez AI)"
      : isHistorical
      ? "Brak archiwalnych źródeł"
      : "Brak potwierdzonych wyników",
    verified: langSearch.used,
    shouldTrade: (hasHolidayMention
      ? "NO"
      : hasEarlyCloseMention || hasMacroMention
      ? "CAUTION"
      : "YES") as "YES" | "CAUTION" | "NO",
    tradeVerdictTitle: isHistorical
      ? "Brak zarchiwizowanego wpisu"
      : langSearch.used
      ? "Wstępny wynik z wyszukiwania"
      : "Brak potwierdzenia w źródłach",
    tradeReason: isHistorical
      ? "Ten dzień nie był wcześniej zapisany w Redis, a wyszukiwarka nie zwróciła potwierdzonych źródeł archiwalnych."
      : langSearch.used
      ? "Gemini nie odpowiedziało na czas — wynik opiera się wyłącznie na snippetach z LangSearch."
      : "Brak potwierdzonych wyników z LangSearch i odpowiedzi AI. Nie zgaduję świąt ani godzin z pamięci.",
    isBankHoliday: hasHolidayMention,
    sessionClosePL: hasEarlyCloseMention
      ? "Wzmianka o early close — sprawdź CME"
      : "Brak potwierdzenia (standardowo 23:00 PL)",
    avoidWindowPL: hasMacroMention
      ? "Sprawdź godziny publikacji makro w źródłach"
      : "Brak potwierdzonego okna",
    majorNews: langSearch.results
      .slice(0, 4)
      .map((r) => `${r.title} (${r.datePublished || targetKey})`),
  };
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
        return NextResponse.json({ error: "Brak połączenia z Redis." }, { status: 500 });
      }
      const dates = ((await redis.smembers("mnq_session_dates")) || []) as string[];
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
      if (cached && cached.verified !== false && cached.modelUsed !== "fallback-no-ai") {
        return NextResponse.json({ ...cached, cached: true });
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: "Brak GEMINI_API_KEY na serwerze." }, { status: 500 });
    }

    const langSearch = await getLangSearchContext(targetKey, isHistorical);
    const headlines = !isHistorical ? await getHeadlines() : [];

    const ai = new GoogleGenAI({ apiKey });

    const searchText = langSearch.results.length
      ? langSearch.results
          .map(
            (r, idx) =>
              `[${idx + 1}] ${r.title}${r.datePublished ? ` (${r.datePublished})` : ""}\nURL: ${r.url}\nOpis: ${r.snippet}`
          )
          .join("\n\n")
      : "- Brak wyników z LangSearch dla tej daty";

    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Micro E-mini Nasdaq 100).",
      `Zweryfikuj warunki sesji na dzień: ${targetKey} (${isHistorical ? "DANE HISTORYCZNE" : "DANE BIEŻĄCE"}).`,
      "KRYTYCZNA ZASADA: NIE używaj żadnych własnych list świąt, early close ani kalendarzy makro z pamięci.",
      "Każde twierdzenie o święcie, skróconym zamknięciu (early close) lub publikacji makro (FOMC/CPI/PPI/NFP) musi wynikać z poniższych wyników wyszukiwania/RSS.",
      "Jeśli w wynikach brak potwierdzenia — napisz wprost, że brak potwierdzenia w źródłach, i nie zmyślaj godzin.",
      "",
      "Wyniki wyszukiwania LangSearch:",
      searchText,
      "",
      "Nagłówki RSS (pomocniczo):",
      headlines.length ? headlines.map((h) => "- " + h).join("\n") : "- Brak RSS",
      "",
      "Zwróć JSON (WYŁĄCZNIE po polsku):",
      '1. shouldTrade: "YES" | "CAUTION" | "NO".',
      '2. tradeVerdictTitle: krótki nagłówek 2-6 słów.',
      "3. tradeReason: 1-2 zdania oparte wyłącznie na źródłach.",
      "4. isBankHoliday: true TYLKO jeśli źródła potwierdzają święto / skróconą sesję.",
      "5. sessionClosePL: potwierdzona godzina lub informacja o braku potwierdzenia.",
      "6. avoidWindowPL: potwierdzone okno lub brak potwierdzenia.",
      "7. majorNews: tablica wyłącznie potwierdzonych w wynikach wydarzeń/nagłówków (pusta tablica jeśli brak).",
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        shouldTrade: { type: Type.STRING, enum: ["YES", "CAUTION", "NO"] },
        tradeVerdictTitle: { type: Type.STRING },
        tradeReason: { type: Type.STRING },
        isBankHoliday: { type: Type.BOOLEAN },
        sessionClosePL: { type: Type.STRING },
        avoidWindowPL: { type: Type.STRING },
        majorNews: { type: Type.ARRAY, items: { type: Type.STRING } },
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

    const aiResult = await generateWithFallback(ai, prompt, schema);

    if (!aiResult) {
      const fallback = buildFallbackPayload(targetKey, isHistorical, langSearch, headlines);
      return NextResponse.json({ ...fallback, cached: false });
    }

    const parsed = JSON.parse(aiResult.text);
    const verified = langSearch.used || headlines.length > 0;

    const payload = {
      dateKey: targetKey,
      updatedAt: new Date().toISOString(),
      modelUsed: aiResult.modelUsed,
      searchSource: langSearch.used
        ? headlines.length
          ? "LangSearch + RSS"
          : "LangSearch"
        : headlines.length
        ? "RSS (bez LangSearch)"
        : "Brak wyników wyszukiwania",
      verified,
      shouldTrade: parsed.shouldTrade,
      tradeVerdictTitle: parsed.tradeVerdictTitle,
      tradeReason: parsed.tradeReason,
      isBankHoliday: Boolean(parsed.isBankHoliday),
      sessionClosePL: parsed.sessionClosePL || "Brak potwierdzenia",
      avoidWindowPL: parsed.avoidWindowPL || "Brak potwierdzenia",
      majorNews: Array.isArray(parsed.majorNews) ? parsed.majorNews : [],
    };

    if (redis && verified) {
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
