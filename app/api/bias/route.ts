import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import Parser from "rss-parser";
import yahooFinance from "yahoo-finance2";

const parser = new Parser();

const SYMBOLS = ["NQ=F", "ES=F", "^TNX", "DX-Y.NYB", "^VIX", "NVDA", "AAPL", "MSFT"];

const RSS_FEEDS = [
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
  "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910",
  "https://feeds.marketwatch.com/marketwatch/topstories/",
];

async function getMarketSnapshots() {
  const results = await Promise.all(
    SYMBOLS.map(async (symbol) => {
      try {
        const quote: any = await yahooFinance.quote(symbol);
        return {
          symbol,
          price: quote?.regularMarketPrice ?? null,
          changePercent:
            typeof quote?.regularMarketChangePercent === "number"
              ? Number(quote.regularMarketChangePercent.toFixed(2))
              : null,
        };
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
            headlines.push(`${feed.title || "RSS"}: ${item.title}`);
          }
        }
      } catch {
        // Ignoruj pojedynczy padnięty feed RSS, żeby nie wyłożyć całego endpointu
      }
    })
  );

  return headlines.slice(0, 20);
}

export async function GET() {
  try {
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

    const prompt = `
