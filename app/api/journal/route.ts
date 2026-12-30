import { NextRequest, NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import { GoogleGenAI, Type } from "@google/genai";
import { SEED_TRADES_2026 } from "../../data/journalSeed";

const redisUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const redisToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

const redis =
  redisUrl && redisToken
    ? new Redis({ url: redisUrl, token: redisToken })
    : null;

const JOURNAL_KEY = "nq_journal_v1";

export type TradeOutcome = "WIN" | "LOSS" | "BE";

export type TradeEntry = {
  id: string;
  year: 2026 | 2027;
  month: string;
  day?: string;
  setup: string;
  rr: number;
  outcome: TradeOutcome;
  notes?: string;
};

export type AccountTypeSetting = {
  id: string;
  name: string;
  profitSplitPct: number;
  flagAfterPayouts: number;
  consistencyLimitPct: number;
};

export type AccountEntry = {
  id: string;
  accountType: string;
  consistencyLimitPct: number;
  profit: number;
  maxDailyProfit: number;
  payouts: number;
  alert: string;
};

export type PayoutEntry = {
  id: string;
  accountId: string;
  date: string;
  grossUsd: number;
  profitSplitPct: number;
  usdPlnRate: number;
  taxRatePct: number;
  invoice?: string;
};

export type JournalState = {
  defaultTaxRatePct: number;
  accountTypes: AccountTypeSetting[];
  accounts: AccountEntry[];
  payouts: PayoutEntry[];
  trades: TradeEntry[];
  updatedAt: string;
};

const DEFAULT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
];

const DEFAULT_STATE: JournalState = {
  defaultTaxRatePct: 19,
  accountTypes: [
    {
      id: "50k-eval",
      name: "50K Eval / PA",
      profitSplitPct: 90,
      flagAfterPayouts: 3,
      consistencyLimitPct: 30,
    },
    {
      id: "150k-pa",
      name: "150K PA",
      profitSplitPct: 90,
      flagAfterPayouts: 3,
      consistencyLimitPct: 25,
    },
  ],
  accounts: [],
  payouts: [],
  trades: SEED_TRADES_2026,
  updatedAt: new Date().toISOString(),
};

function cleanJsonText(raw: string): string {
  return raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

async function readState(): Promise<JournalState> {
  if (!redis) return DEFAULT_STATE;
  const raw = (await redis.get(JOURNAL_KEY)) as Partial<JournalState> | null;
  if (!raw) return DEFAULT_STATE;
  const trades =
    Array.isArray(raw.trades) && raw.trades.length > 0
      ? raw.trades
      : SEED_TRADES_2026;
  return {
    defaultTaxRatePct:
      typeof raw.defaultTaxRatePct === "number" ? raw.defaultTaxRatePct : 19,
    accountTypes:
      Array.isArray(raw.accountTypes) && raw.accountTypes.length > 0
        ? raw.accountTypes
        : DEFAULT_STATE.accountTypes,
    accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
    payouts: Array.isArray(raw.payouts) ? raw.payouts : [],
    trades,
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

export async function GET() {
  try {
    const state = await readState();
    return NextResponse.json(state);
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Błąd odczytu journala." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    if (body?.action === "analyze_mistakes") {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return NextResponse.json(
          { error: "Brak GEMINI_API_KEY na serwerze." },
          { status: 500 }
        );
      }

      const state = await readState();
      const targetYear = body.year ? Number(body.year) : null;
      const trades = (
        targetYear
          ? state.trades.filter((t) => Number(t.year) === targetYear)
          : state.trades
      ).slice(-300);

      if (trades.length === 0) {
        return NextResponse.json(
          { error: "Brak trade'ów do analizy." },
          { status: 400 }
        );
      }

      const ai = new GoogleGenAI({ apiKey });
      const prompt = [
        "Jesteś doświadczonym, bezpośrednim coachem tradera kontraktów MNQ (ICT/SMC).",
        "Przeanalizuj poniższą historię trade'ów (w tym notatki i przypadki, gdzie notatek brakuje).",
        "Odpowiedz WYŁĄCZNIE po polsku, konkretnie, bez lania wody.",
        "Zwróć uwagę na: setupy, które zabierają R, powtarzające się błędy z notatek, brak notatek przy stratach/BE, serie strat oraz dyscyplinę.",
        "",
        "Dane trade'ów:",
        JSON.stringify(trades),
      ].join("\n");

      const schema = {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING },
          topMistakes: { type: Type.ARRAY, items: { type: Type.STRING } },
          setupActions: { type: Type.ARRAY, items: { type: Type.STRING } },
          nextSessionRules: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: [
          "summary",
          "topMistakes",
          "setupActions",
          "nextSessionRules",
        ],
      };

      let lastErr: any = null;
      for (const modelName of DEFAULT_MODELS) {
        try {
          const resp = await ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: schema,
            },
          });
          if (resp.text) {
            return NextResponse.json({
              analysis: JSON.parse(cleanJsonText(resp.text)),
              modelUsed: modelName,
              analyzedCount: trades.length,
            });
          }
        } catch (err: any) {
          lastErr = err;
        }
      }

      return NextResponse.json(
        {
          error:
            lastErr?.message ||
            "Modele AI są chwilowo przeciążone (503). Spróbuj za moment.",
        },
        { status: 503 }
      );
    }

    const current = await readState();
    const nextState: JournalState = {
      defaultTaxRatePct:
        typeof body.defaultTaxRatePct === "number"
          ? body.defaultTaxRatePct
          : current.defaultTaxRatePct,
      accountTypes: Array.isArray(body.accountTypes)
        ? body.accountTypes
        : current.accountTypes,
      accounts: Array.isArray(body.accounts) ? body.accounts : current.accounts,
      payouts: Array.isArray(body.payouts) ? body.payouts : current.payouts,
      trades: Array.isArray(body.trades) ? body.trades : current.trades,
      updatedAt: new Date().toISOString(),
    };

    if (redis) {
      await redis.set(JOURNAL_KEY, nextState);
    }

    return NextResponse.json(nextState);
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Błąd zapisu journala." },
      { status: 500 }
    );
  }
}
