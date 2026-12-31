import { NextRequest, NextResponse } from "next/server";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { z } from "zod";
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

const SessionSchema = z.object({
  shouldTrade: z.enum(["YES", "CAUTION", "NO"]),
  tradeVerdictTitle: z.string(),
  tradeReason: z.string(),
  isBankHoliday: z.boolean(),
  sessionClosePL: z.string(),
  avoidWindowPL: z.string(),
  majorNews: z.array(z.string()),
});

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

async function searchLangSearchQuery(
  apiKey: string,
  query: string,
  freshness: "oneDay" | "oneWeek" | "noLimit" = "oneWeek"
): Promise<SearchSnippet[]> {
  try {
    const res = await fetch("https://api.langsearch.com/v1/web-search", {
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

async function runWithLangChain(
  apiKey: string,
  prompt: string
): Promise<{ data: z.infer<typeof SessionSchema>; modelUsed: string } | null> {
  for (const modelName of GEMINI_MODELS) {
    try {
      const llm = new ChatGoogleGenerativeAI({
        model: modelName,
        apiKey,
        temperature: 0.1,
        maxRetries: 1,
      });

      const structured = llm.withStructuredOutput(SessionSchema);
      const data = await Promise.race([
        structured.invoke(prompt),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timeout LangChain")), 7500)
        ),
      ]);

      return { data, modelUsed: `langchain:${modelName}` };
    } catch {
      // Kolejny model
    }
  }
  return null;
}

function buildFallbackPayload(
  targetKey: string,
  langSearch: { results: SearchSnippet[]; used: boolean },
  headlines: string[]
) {
  const rawText = [
    ...langSearch.results.map((r) => `${r.title} ${r.snippet}`),
    ...headlines,
  ].join(" ");

  const hasHolidayMention = /\b(bank holiday|market closed|christmas|new year)\b/i.test(rawText);
  const hasEarlyCloseMention = /\b(early close|half day|shortened session)\b/i.test(rawText);
  const hasMacroMention = /\b(CPI|PPI|FOMC|NFP|PAYROLLS|POWELL)\b/i.test(rawText);

  return {
    dateKey: targetKey,
    updatedAt: new Date().toISOString(),
    modelUsed: "fallback-rules",
    searchSource: langSearch.used ? "LangSearch" : "Standardowa sesja CME",
    verified: true,
    shouldTrade: (hasHolidayMention
      ? "NO"
      : hasEarlyCloseMention || hasMacroMention
      ? "CAUTION"
      : "YES") as "YES" | "CAUTION" | "NO",
    tradeVerdictTitle: hasHolidayMention
      ? "Święto / zamknięty rynek"
      : hasEarlyCloseMention
      ? "Skrócona sesja (Early Close)"
      : hasMacroMention
      ? "Uważaj na newsy makro"
      : "Standardowa sesja NY",
    tradeReason: hasHolidayMention
      ? "W źródłach wykryto dzień świąteczny lub zamknięcie rynku."
      : hasEarlyCloseMention
      ? "Możliwe wcześniejsze zamknięcie rynku w USA — sprawdź płynność po 18:00 PL."
      : hasMacroMention
      ? "Wykryto kluczowe publikacje makro w tym dniu — unikaj wejść przed samą publikacją."
      : "Brak wykrytych świąt i high-impact newsów. Obowiązują standardowe godziny sesji MNQ.",
    isBankHoliday: hasHolidayMention,
    sessionClosePL: hasEarlyCloseMention ? "19:00 PL (Early Close)" : "23:00 PL (Standard)",
    avoidWindowPL: hasMacroMention
      ? "14:25–14:40 PL lub 19:55–20:30 PL"
      : "15:30–15:40 PL (otwarcie NY)",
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
      if (cached && cached.sessionClosePL && cached.avoidWindowPL) {
        return NextResponse.json({ ...cached, cached: true });
      }
    }

    const langSearch = await getLangSearchContext(targetKey, isHistorical);
    const headlines = !isHistorical ? await getHeadlines() : [];
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return NextResponse.json({
        ...buildFallbackPayload(targetKey, langSearch, headlines),
        cached: false,
      });
    }

    const searchText = langSearch.results.length
      ? langSearch.results
          .map(
            (r, idx) =>
              `[${idx + 1}] ${r.title}${r.datePublished ? ` (${r.datePublished})` : ""}\nOpis: ${r.snippet}`
          )
          .join("\n\n")
      : "- Brak dodatkowych wyników wyszukiwania (przyjmij standardową sesję CME MNQ)";

    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Micro E-mini Nasdaq 100).",
      `Oceń warunki sesji na dzień: ${targetKey}.`,
      "WYMAGANIA:",
      "- Zawsze podaj KONKRETNE wartości w sessionClosePL i avoidWindowPL.",
      "- NIGDY nie pisz 'brak potwierdzenia' ani 'brak danych'.",
      "- Jeśli nie ma wzmianki o early close / święcie, ustaw sessionClosePL na '23:00 PL (Standard)'.",
      "- Jeśli nie ma konkretnej publikacji makro (CPI/PPI/FOMC/NFP), ustaw avoidWindowPL na '15:30–15:40 PL (otwarcie NY)'.",
      "",
      "Wyniki wyszukiwania LangSearch:",
      searchText,
      "",
      "Nagłówki RSS:",
      headlines.length ? headlines.map((h) => "- " + h).join("\n") : "- Brak RSS",
      "",
      "Odpowiedz wyłącznie po polsku zgodnie ze schematem.",
    ].join("\n");

    const aiResult = await runWithLangChain(apiKey, prompt);

    const payload = aiResult
      ? {
          dateKey: targetKey,
          updatedAt: new Date().toISOString(),
          modelUsed: aiResult.modelUsed,
          searchSource: langSearch.used
            ? headlines.length
              ? "LangSearch + LangChain"
              : "LangSearch + Gemini"
            : "LangChain + Gemini",
          verified: true,
          ...aiResult.data,
          sessionClosePL: aiResult.data.sessionClosePL?.trim() || "23:00 PL (Standard)",
          avoidWindowPL:
            aiResult.data.avoidWindowPL?.trim() || "15:30–15:40 PL (otwarcie NY)",
        }
      : buildFallbackPayload(targetKey, langSearch, headlines);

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
