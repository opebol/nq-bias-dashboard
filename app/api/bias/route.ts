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

const RSS_FEEDS = [
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
  "https://feeds.marketwatch.com/marketwatch/topstories/",
];

const DEFAULT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];

// Możesz tu dopisywać stałe wydarzenia makro na przyszłe daty
const KNOWN_MACRO_EVENTS: Record<string, string[]> = {
  "2026-12-09": [
    "20:00 PL (14:00 ET) — FOMC / Decyzja Fed ws. stóp procentowych",
  ],
  "2026-12-10": ["14:30 PL (08:30 ET) — Initial Jobless Claims"],
};

const WARSAW_TZ = "Europe/Warsaw";

function isValidDateKey(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: WARSAW_TZ,
  });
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
        if (msg.includes("404") || msg.includes("NOT_FOUND")) break;
        const isTransient =
          msg.includes("503") ||
          msg.includes("UNAVAILABLE") ||
          msg.includes("429");
        if (!isTransient) break;
        await sleep(attempt * 800);
      }
    }
  }

  throw lastError || new Error("Żaden model AI z listy nie był dostępny.");
}

async function getHeadlines() {
  const headlines: string[] = [];
  await Promise.all(
    RSS_FEEDS.map(async (url) => {
      try {
        const feed = await parser.parseURL(url);
        for (const item of (feed.items || []).slice(0, 6)) {
          if (item.title) headlines.push(item.title);
        }
      } catch {
        // Ignoruj niedostępny feed
      }
    })
  );
  return headlines.slice(0, 14);
}

export async function GET(req: NextRequest) {
  try {
    const mode = req.nextUrl.searchParams.get("mode");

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

    const headlines = isHistorical ? [] : await getHeadlines();
    const knownEvents = KNOWN_MACRO_EVENTS[targetKey] || [];
    const ai = new GoogleGenAI({ apiKey });

    const prompt = [
      "Jesteś asystentem tradera kontraktów futures MNQ (Micro E-mini Nasdaq 100).",
      `Sprawdź warunki sesji i ryzyka kalendarzowe na dzień: ${targetKey}.`,
      "",
      "Znane wydarzenia makro na ten dzień (MUSISZ je uwzględnić w majorNews):",
      knownEvents.length ? JSON.stringify(knownEvents) : "[]",
      "",
      "Aktualne nagłówki RSS (pomocniczo, dla kontekstu zmienności):",
      headlines.length ? headlines.map((h) => "- " + h).join("\n") : "- Brak RSS",
      "",
      "Zasady odpowiedzi (odpowiadaj WYŁĄCZNIE po polsku, krótko i konkretnie):",
      '1. shouldTrade: "YES" (normalny dzień do tradingu), "CAUTION" (ostrożnie: np. CPI/PPI/FOMC/NFP, wczesne zamknięcie, okres międzyświąteczny 24-31 grudnia), albo "NO" (święto bankowe w USA / zamknięta giełda).',
      "2. tradeVerdictTitle: krótki nagłówek 2-5 słów, np. \"Można normalnie tradować\", \"Ostrożnie — wczesne zamknięcie\" lub \"Nie traduj — Bank Holiday\".",
      "3. tradeReason: 1-2 konkretne zdania, DLACZEGO i jak się zachować (np. jeśli sesja zamyka się wcześniej o 19:15 PL, napisz wprost: po 18:00 już nie szukaj pozycji; jeśli jest FOMC/CPI, napisz, żeby nie wchodzić 15 min przed publikacją; jeśli jest końcówka grudnia, wspomnij o niższej płynności).",
      "4. isBankHoliday: true jeśli w USA jest święto bankowe (giełda zamknięta lub skrócona sesja).",
      '5. sessionClosePL: godzina zamknięcia sesji MNQ w czasie polskim (PL). Standardowo "23:00 PL (Standardowo)" zimą CET (albo "22:00 PL" przy krótkim rozjeździe DST). W dni skróconej sesji podaj dokładną godzinę w PL, np. "19:15 PL (Wczesne zamknięcie)".',
      "6. avoidWindowPL: krótka informacja, kiedy odpuścić trading tego dnia, np. \"14:15–14:45 PL (CPI)\", \"Po 18:00 PL\", \"Cały dzień\" albo \"Brak — standardowe godziny\".",
      '7. majorNews: tablica stringów z kluczowymi publikacjami makro dla USD/MNQ na ten dzień (CPI, PPI, FOMC, NFP, Initial Jobless Claims, wystąpienia Powella). Każdy wpis z godziną, np. "14:30 PL (08:30 ET) — CPI r/r". Jeśli brak, zwróć [].',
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
      shouldTrade: parsed.shouldTrade,
      tradeVerdictTitle: parsed.tradeVerdictTitle,
      tradeReason: parsed.tradeReason,
      isBankHoliday: Boolean(parsed.isBankHoliday),
      sessionClosePL: parsed.sessionClosePL || "23:00 PL (Standardowo)",
      avoidWindowPL: parsed.avoidWindowPL || "Brak — standardowe godziny",
      majorNews: mergedNews,
    };

    if (redis) {
      await redis.set(cacheKey, payload, isHistorical ? undefined : { ex: 14400 });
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
