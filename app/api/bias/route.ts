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

function getTodayKey() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Warsaw",
  });
}

async function getMarketSnapshots() {
  const results = await Promise.all(
    SYMBOLS.map(async (symbol) => {
      try {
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
        const prevClose = meta?.chartPreviousClose ?? meta?.previousClose ?? null;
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

export async function GET(req: NextRequest) {
  try {
    const requestedDate = req.nextUrl.searchParams.get("date");
    const todayKey = getTodayKey();

    if (requestedDate && redis) {
      const saved = await redis.get("nq_bias:" + requestedDate);
      const dates = ((await redis.smembers("nq_bias_dates")) || []).sort().reverse();
      if (!saved) {
        return NextResponse.json(
          { error: "Brak zapisanego biasu dla dnia " + requestedDate, dates },
          { status: 404 }
        );
      }
      return NextResponse.json({ ...(saved as object), dateKey: requestedDate, dates });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "Brak zmiennej środowiskowej GEMINI_API_KEY na serwerze." },
        { status: 500 }
      );
    }

    const [markets, headlines] = await Promise.all([
      getMarketSnapshots(),
      getHeadlines(),
    ]);

    const ai = new GoogleGenAI({ apiKey });

    const headlinesText = headlines.length
      ? headlines.map((h) => "- " + h).join("\n")
      : "- Brak nagłówków RSS (bazuj na korelacjach)";

    const prompt = [
      "Jesteś analitykiem makroekonomicznym i rynkowym specjalizującym się WYŁĄCZNIE w Nasdaq 100 (NQ).",
      "Oceń GŁÓWNY bias (wyższy interwał / sesja główna, NIE szum z 1m czy 5m) dla NQ na podstawie poniższych danych.",
      "",
      "Dane rynkowe (Yahoo Finance):",
      JSON.stringify(markets, null, 2),
      "",
      "Najnowsze nagłówki ze świata / makro / tech:",
      headlinesText,
      "",
      "Zasady:",
      "1. bullishPercent + bearishPercent MUSI równać się dokładnie 100 (liczby całkowite).",
      "2. confidencePercent to pewność sygnału (0-100).",
      '3. direction to "BULLISH", "BEARISH" albo "NEUTRAL / RANGE".',
      "4. Uwzględniaj wrażliwość NQ na rentowności (^TNX), dolara (DX-Y.NYB), strach (^VIX) oraz liderów AI/Big Tech (NVDA, AAPL, MSFT).",
      "5. Pisz krótko, konkretnie, po polsku.",
    ].join("\n");

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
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
        },
      },
    });

    const rawText = response.text;
    if (!rawText) {
      throw new Error("Gemini zwróciło pustą odpowiedź.");
    }

    const analysis = JSON.parse(rawText);
    const total =
      (analysis.bullishPercent ?? 50) + (analysis.bearishPercent ?? 50);
    const bullishPercent =
      total === 100
        ? analysis.bullishPercent
        : Math.round(((analysis.bullishPercent ?? 50) / Math.max(total, 1)) * 100);
    const bearishPercent = 100 - bullishPercent;

    const payload = {
      updatedAt: new Date().toISOString(),
      dateKey: todayKey,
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

    let dates: string[] = [todayKey];
    if (redis) {
      await redis.set("nq_bias:" + todayKey, payload);
      await redis.sadd("nq_bias_dates", todayKey);
      dates = ((await redis.smembers("nq_bias_dates")) || []).sort().reverse();
    }

    return NextResponse.json({ ...payload, dates });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Błąd podczas generowania biasu dla NQ." },
      { status: 500 }
    );
  }
}
