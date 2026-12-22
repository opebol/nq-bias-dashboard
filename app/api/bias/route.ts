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

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Warsaw",
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
          return response.text;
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
          const target14Utc = Math.floor(
            new Date(targetDate + "T14:00:00Z").getTime() / 1000
          );
          const period1 = target14Utc - 3 * 24 * 60 * 60;
          const period2 = target14Utc + 6 * 60 * 60;
          const url =
            "https://query1.finance.yahoo.com/v8/finance/chart/" +
            encodeURIComponent(symbol) +
            "?interval=1h&period1=" +
            period1 +
            "&period2=" +
            period2;
          const res = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0" },
            cache: "no-store",
          });
          const json = await res.json();
          const r = json?.chart?.result?.[0];
          const ts: number[] = r?.timestamp || [];
          const closes: (number | null)[] =
            r?.indicators?.quote?.[0]?.close || [];

          let bestIdx = -1;
          let bestDiff = Infinity;
          ts.forEach((t, i) => {
            if (typeof closes[i] === "number" && t <= target14Utc + 1800) {
              const diff = Math.abs(t - target14Utc);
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
          "https://query1.finance.yahoo.com/v8/finance/chart/" +
          encodeURIComponent(symbol) +
          "?interval=1d&range=2d";
        const res = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0" },
          cache: "no-store",
        });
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

    const requestedDate = req.nextUrl.searchParams.get("date");
    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
    const todayKey = getTodayKey();
    const targetKey = requestedDate || todayKey;
    const isHistorical = targetKey < todayKey;

    if (!forceRefresh && redis) {
      const saved = await redis.get("nq_bias:" + targetKey);
      if (saved) {
        const calendar = await getCalendarSummaries();
        return NextResponse.json({
          ...(saved as object),
          dateKey: targetKey,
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
      ? "- Analiza historyczna dla daty " +
        targetKey +
        " na moment ok. 15:00 CET (14:00 UTC), tuż przed otwarciem sesji w Nowym Jorku. Brak archiwalnych RSS. NIE używaj wiedzy o tym, jak zamknął się ten dzień ani co wydarzyło się później."
      : headlines.length
      ? headlines.map((h) => "- " + h).join("\n")
      : "- Brak nagłówków RSS (bazuj na korelacjach)";

    const prompt = [
      "Jesteś analitykiem makroekonomicznym i rynkowym specjalizującym się WYŁĄCZNIE w Nasdaq 100 (NQ).",
      "Oceń GŁÓWNY bias (wyższy interwał / sesja główna, NIE szum z 1m czy 5m) dla NQ na dzień " +
        targetKey +
        ".",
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
      "4. Uwzględniaj wrażliwość NQ na rentowności (^TNX), dolara (DX-Y.NYB), strach (^VIX) oraz liderów AI/Big Tech (NVDA, AAPL, MSFT).",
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

    const payload = {
      updatedAt: new Date().toISOString(),
      dateKey: targetKey,
      source: isHistorical ? "backfill_1500_approx" : "live_1500",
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
      markets,
      headlinesCount: headlines.length,
    };

    if (redis) {
      await redis.set("nq_bias:" + targetKey, payload);
      await redis.sadd("nq_bias_dates", targetKey);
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
