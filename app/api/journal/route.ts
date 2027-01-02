import { NextResponse } from "next/server";
import https from "node:https";
import { Redis } from "@upstash/redis";
import * as journalSeed from "../../data/journalSeed";
import { dispatchJournalAlerts } from "../../lib/journalAlerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  setups: string[];
  noTradeDays: Record<string, string[]>;
  accountTypes: AccountTypeSetting[];
  accounts: AccountEntry[];
  payouts: PayoutEntry[];
  trades: TradeEntry[];
  updatedAt: string;
};

type MistakeItem = {
  title: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  evidence: string;
  fix: string;
};

type SetupPlaybookItem = {
  setup: string;
  action: string;
  rationale: string;
  invalidation: string;
};

type AnalysisMetricsSnapshot = {
  tradesCount: number;
  wins: number;
  losses: number;
  be: number;
  winRatePct: number;
  totalR: number;
  avgR: number;
  expectancyR: number;
  weakestSetup: string;
  strongestSetup: string;
};

type MistakeAnalysis = {
  summary: string;
  headlineTakeaway: string;
  metricsSnapshot: AnalysisMetricsSnapshot;
  topMistakes: MistakeItem[];
  setupActions: SetupPlaybookItem[];
  nextSessionRules: string[];
};

const REDIS_KEY = "mnq:journal:state:v1";
const PAYOUT_YEAR_PREFIX = "2027-";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.0-flash",
];

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

class RedisConfigError extends Error {
  constructor(message?: string) {
    super(
      message ||
        "Brak konfiguracji Upstash Redis (ustaw UPSTASH_REDIS_REST_URL oraz UPSTASH_REDIS_REST_TOKEN w Vercel Environment Variables i zrób Redeploy)."
    );
    this.name = "RedisConfigError";
  }
}

function cleanEnvValue(v?: string): string {
  return (v || "").trim().replace(/^["']|["']$/g, "");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMonth(month: string): string {
  const idx = MONTHS.findIndex((m) => m.toLowerCase() === String(month || "").trim().toLowerCase());
  return idx >= 0 ? MONTHS[idx] : "January";
}

function parseDayNumber(day: unknown): number {
  const match = String(day ?? "").match(/\d+/);
  return match ? parseInt(match[0], 10) : 0;
}

function normalizeNoTradeDays(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const match = key.match(/^(\d{4})[-_\s]([A-Za-z]+)$/);
    const normKey = match ? `${Number(match[1])}-${normalizeMonth(match[2])}` : key.trim();
    if (!normKey || !Array.isArray(value)) continue;
    const days = Array.from(
      new Set(
        value
          .map((d) => parseDayNumber(d))
          .filter((n) => n >= 1 && n <= 31)
          .map((n) => String(n))
      )
    ).sort((a, b) => Number(a) - Number(b));
    if (days.length > 0) {
      out[normKey] = days;
    }
  }
  return out;
}

function normalizePayouts(raw: unknown): PayoutEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p): p is PayoutEntry =>
    Boolean(p && typeof p.date === "string" && p.date.startsWith(PAYOUT_YEAR_PREFIX))
  );
}

function getSeedSetups(): string[] {
  const mod = journalSeed as unknown as Record<string, unknown>;
  const candidates = [mod.SPREADSHEET_SETUPS, mod.DEFAULT_SETUPS, mod.SEED_SETUPS];
  for (const c of candidates) {
    if (Array.isArray(c) && c.length > 0) {
      return c.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
    }
  }
  return ["bpr", "fvg", "ifvg", "ob", "oob", "rb", "cisd", "bos", "choch"];
}

function getSeedTrades(): TradeEntry[] {
  const mod = journalSeed as unknown as Record<string, unknown>;
  const candidates = [
    mod.INITIAL_TRADES,
    mod.SEED_TRADES_2026,
    mod.SEED_TRADES,
    mod.TRADES_2026,
    mod.DEFAULT_TRADES,
  ];
  for (const c of candidates) {
    if (Array.isArray(c) && c.length > 0) {
      return c as TradeEntry[];
    }
  }
  return [];
}

function getRedis(): Redis | null {
  const url = cleanEnvValue(
    process.env.UPSTASH_REDIS_REST_URL ||
      process.env.KV_REST_API_URL ||
      process.env.UPSTASH_REDIS_KV_REST_API_URL
  );
  const token = cleanEnvValue(
    process.env.UPSTASH_REDIS_REST_TOKEN ||
      process.env.KV_REST_API_TOKEN ||
      process.env.UPSTASH_REDIS_KV_REST_API_TOKEN
  );

  if (!url && !token) return null;
  if (!url || !token) {
    throw new RedisConfigError(
      "Niekompletna konfiguracja Upstash Redis: brakuje URL lub TOKEN."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RedisConfigError(
      `Redis URL invalid: "${url.slice(0, 32)}" nie jest poprawnym adresem URL.`
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new RedisConfigError(
      `Redis URL invalid: protokół "${parsed.protocol}" nie jest obsługiwany (wymagane https://).`
    );
  }

  return new Redis({ url: parsed.toString(), token });
}

function defaultState(): JournalState {
  return {
    defaultTaxRatePct: 19,
    setups: getSeedSetups(),
    noTradeDays: {},
    accountTypes: [
      {
        id: "at-50k",
        name: "50K Eval / PA",
        profitSplitPct: 90,
        flagAfterPayouts: 3,
        consistencyLimitPct: 30,
      },
    ],
    accounts: [],
    payouts: [],
    trades: getSeedTrades(),
    updatedAt: new Date().toISOString(),
  };
}

function normalizeState(raw: Partial<JournalState> | null | undefined): JournalState {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;

  return {
    defaultTaxRatePct: Number.isFinite(Number(raw.defaultTaxRatePct))
      ? Number(raw.defaultTaxRatePct)
      : base.defaultTaxRatePct,
    setups: Array.isArray(raw.setups)
      ? raw.setups.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : base.setups,
    noTradeDays: normalizeNoTradeDays(raw.noTradeDays),
    accountTypes: Array.isArray(raw.accountTypes) ? raw.accountTypes : base.accountTypes,
    accounts: Array.isArray(raw.accounts) ? raw.accounts : base.accounts,
    payouts: normalizePayouts(raw.payouts),
    trades: Array.isArray(raw.trades) ? raw.trades : base.trades,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

async function readState(): Promise<JournalState> {
  const redis = getRedis();
  if (!redis) return defaultState();
  const data = await redis.get<JournalState>(REDIS_KEY);
  if (data == null) {
    const initial = defaultState();
    await redis.set(REDIS_KEY, initial);
    return initial;
  }
  const normalized = normalizeState(data);
  if ((data.payouts || []).length !== normalized.payouts.length) {
    await redis.set(REDIS_KEY, normalized);
  }
  return normalized;
}

async function writeState(state: JournalState): Promise<JournalState> {
  const next: JournalState = {
    ...normalizeState(state),
    updatedAt: new Date().toISOString(),
  };
  const redis = getRedis();
  if (!redis) {
    throw new RedisConfigError();
  }
  await redis.set(REDIS_KEY, next);
  return next;
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("```")) {
    return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  }
  return trimmed;
}

function isRetryableGeminiError(status: number, message: string): boolean {
  if ([429, 500, 503, 504].includes(status)) return true;
  const lower = message.toLowerCase();
  return (
    lower.includes("high demand") ||
    lower.includes("overloaded") ||
    lower.includes("unavailable") ||
    lower.includes("try again later")
  );
}

function postGeminiHttps(
  model: string,
  apiKey: string,
  payload: unknown
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request(
      {
        hostname: "generativelanguage.googleapis.com",
        port: 443,
        path: `/v1beta/models/${model}:generateContent`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "x-goog-api-key": apiKey,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = { error: { message: text || "Niepoprawny JSON z Gemini." } };
          }
          const status = res.statusCode || 500;
          resolve({ ok: status >= 200 && status < 300, status, data: parsed });
        });
      }
    );

    req.on("error", (err) => reject(err));
    req.write(body);
    req.end();
  });
}

async function callGeminiWithFallback(
  primaryModel: string,
  apiKey: string,
  payload: unknown
): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; modelUsed: string }> {
  const models = Array.from(new Set([primaryModel, ...FALLBACK_GEMINI_MODELS]));
  let lastResult: { ok: boolean; status: number; data: Record<string, unknown>; modelUsed: string } = {
    ok: false,
    status: 503,
    data: { error: { message: "Brak odpowiedzi z Gemini API." } },
    modelUsed: primaryModel,
  };

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await postGeminiHttps(model, apiKey, payload);
      lastResult = { ...res, modelUsed: model };
      if (res.ok) return lastResult;

      const errMsg =
        ((res.data?.error as { message?: string } | undefined)?.message as string | undefined) || "";
      if (!isRetryableGeminiError(res.status, errMsg)) {
        break;
      }
      if (attempt === 0) {
        await sleep(1200);
      }
    }
  }

  return lastResult;
}

function buildMetricsSnapshot(trades: TradeEntry[]): AnalysisMetricsSnapshot {
  const tradesCount = trades.length;
  const wins = trades.filter((t) => t.outcome === "WIN").length;
  const losses = trades.filter((t) => t.outcome === "LOSS").length;
  const be = trades.filter((t) => t.outcome === "BE").length;
  const totalR = trades.reduce((sum, t) => sum + (Number(t.rr) || 0), 0);
  const avgR = tradesCount > 0 ? totalR / tradesCount : 0;
  const decided = wins + losses;
  const winRatePct = decided > 0 ? (wins / decided) * 100 : 0;

  const bySetup = new Map<string, { r: number; count: number }>();
  for (const t of trades) {
    const key = (t.setup || "unknown").trim().toLowerCase();
    const prev = bySetup.get(key) || { r: 0, count: 0 };
    bySetup.set(key, { r: prev.r + (Number(t.rr) || 0), count: prev.count + 1 });
  }

  const ranked = Array.from(bySetup.entries()).sort((a, b) => a[1].r - b[1].r);
  const weakest = ranked[0];
  const strongest = ranked[ranked.length - 1];

  return {
    tradesCount,
    wins,
    losses,
    be,
    winRatePct: Number(winRatePct.toFixed(1)),
    totalR: Number(totalR.toFixed(2)),
    avgR: Number(avgR.toFixed(2)),
    expectancyR: Number(avgR.toFixed(2)),
    weakestSetup: weakest
      ? `${weakest[0].toUpperCase()} (${weakest[1].r >= 0 ? "+" : ""}${weakest[1].r.toFixed(2)}R)`
      : "n/a",
    strongestSetup: strongest
      ? `${strongest[0].toUpperCase()} (${strongest[1].r >= 0 ? "+" : ""}${strongest[1].r.toFixed(2)}R)`
      : "n/a",
  };
}

function normalizeSeverity(value: unknown): "HIGH" | "MEDIUM" | "LOW" {
  const upper = String(value || "").toUpperCase();
  if (upper === "HIGH" || upper === "MEDIUM" || upper === "LOW") return upper;
  return "MEDIUM";
}

export async function GET() {
  try {
    const state = await readState();
    return NextResponse.json(state);
  } catch (e: unknown) {
    if (e instanceof RedisConfigError) {
      return NextResponse.json({ error: e.message }, { status: 503 });
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Błąd odczytu journala." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();

    if (body?.action === "seed_trades") {
      const current = await readState();
      const seedTrades = getSeedTrades();
      const existingIds = new Set(current.trades.map((t) => t.id));
      const mergedTrades = [
        ...current.trades,
        ...seedTrades.filter((t) => !existingIds.has(t.id)),
      ];
      const saved = await writeState({ ...current, trades: mergedTrades });
      await dispatchJournalAlerts(saved);
      return NextResponse.json(saved);
    }

    if (body?.action === "analyze_mistakes") {
      const apiKey = cleanEnvValue(process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return NextResponse.json(
          { error: "Brak GEMINI_API_KEY w zmiennych środowiskowych." },
          { status: 500 }
        );
      }

      const state = await readState();
      const targetYear = body?.year ? Number(body.year) : null;
      const trades = targetYear
        ? state.trades.filter((t) => Number(t.year) === targetYear)
        : state.trades;

      if (trades.length === 0) {
        return NextResponse.json(
          { error: "Brak trade'ów do analizy dla wybranego okresu." },
          { status: 400 }
        );
      }

      const metricsSnapshot = buildMetricsSnapshot(trades);
      const compactTrades = trades.map((t) => ({
        date: `${t.year}-${t.month}${t.day ? `-${t.day}` : ""}`,
        setup: t.setup,
        rr: t.rr,
        outcome: t.outcome,
        notes: t.notes || "",
      }));

      const prompt = [
        "Jesteś analitykiem ryzyka i egzekucji dla tradera futures MNQ (sesja NY 09:30-16:00).",
        "Przeanalizuj WYŁĄCZNIE poniższe dane z journala (notatki, serie strat/wygranych, RR, rozkład wyników).",
        "ZAKAZ: Nie wymyślaj definicji setupów ani 'warunków inwalidacji setupu', bo nie znasz pełnych reguł wejścia tradera.",
        "Skup się na: (1) wzorcach z notatek, (2) seriach strat/wygranych (np. zachowanie po stratach z rzędu), (3) dniach z kluczowymi newsami jeśli pojawiają się w notatkach, (4) konkretnych limitach sesyjnych.",
        `Metryki: ${JSON.stringify(metricsSnapshot)}`,
        "Dane trade'ów (JSON):",
        JSON.stringify(compactTrades),
        "",
        "Zwróć WYŁĄCZNIE poprawny obiekt JSON w formacie:",
        JSON.stringify({
          headlineTakeaway: "Jedno konkretne zdanie podsumowujące główny wyciek R z notatek/serii",
          summary: "2-3 zdania rzeczowej diagnozy opartej wyłącznie na notatkach i wynikach",
          topMistakes: [
            {
              title: "Krótka nazwa błędu z notatek/serii",
              severity: "HIGH",
              evidence: "Konkretne cytaty/motywy z notatek, liczby lub serie W/L",
              fix: "Konkretna reguła zachowania (np. stop po stratach lub redukcja w dni newsowe)",
            },
          ],
          setupActions: [
            {
              setup: "nazwa z danych",
              action: "Obserwuj / Ogranicz / Utrzymaj",
              rationale: "Uzasadnienie wyłącznie z RR i notatek w próbie",
              invalidation: "Brak — oceń na wykresie wg własnych reguł",
            },
          ],
          nextSessionRules: ["Reguła 1 z notatek/serii", "Reguła 2", "Reguła 3"],
        }),
      ].join("\n");

      const rawModel = cleanEnvValue(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL)
        .replace(/^models\//i, "");
      const cleanModel = /^[a-zA-Z0-9._-]+$/.test(rawModel)
        ? rawModel
        : DEFAULT_GEMINI_MODEL;

      const geminiRes = await callGeminiWithFallback(cleanModel, apiKey, {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.25,
        },
      });

      if (!geminiRes.ok) {
        const errObj = geminiRes.data?.error as { message?: string } | undefined;
        return NextResponse.json(
          { error: errObj?.message || `Błąd Gemini API (HTTP ${geminiRes.status}).` },
          { status: 502 }
        );
      }

      const candidates = geminiRes.data?.candidates as
        | Array<{ content?: { parts?: Array<{ text?: string }> } }>
        | undefined;
      const rawText = candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        return NextResponse.json(
          { error: "Gemini zwrócił pustą odpowiedź." },
          { status: 502 }
        );
      }

      const parsed = JSON.parse(extractJsonObject(rawText)) as Partial<MistakeAnalysis> & {
        topMistakes?: Array<string | Partial<MistakeItem>>;
        setupActions?: Array<string | Partial<SetupPlaybookItem>>;
      };

      const topMistakes: MistakeItem[] = Array.isArray(parsed.topMistakes)
        ? parsed.topMistakes.map((item, idx) =>
            typeof item === "string"
              ? {
                  title: `Błąd #${idx + 1}`,
                  severity: "MEDIUM",
                  evidence: "Wynika z rozkładu wyników i notatek w próbce.",
                  fix: item,
                }
              : {
                  title: String(item.title || `Błąd #${idx + 1}`),
                  severity: normalizeSeverity(item.severity),
                  evidence: String(item.evidence || ""),
                  fix: String(item.fix || ""),
                }
          )
        : [];

      const setupActions: SetupPlaybookItem[] = Array.isArray(parsed.setupActions)
        ? parsed.setupActions.map((item) =>
            typeof item === "string"
              ? {
                  setup: "MNQ",
                  action: "Aktualizacja",
                  rationale: item,
                  invalidation: "Brak — oceń na wykresie wg własnych reguł",
                }
              : {
                  setup: String(item.setup || "MNQ").toUpperCase(),
                  action: String(item.action || "Dostosuj"),
                  rationale: String(item.rationale || ""),
                  invalidation: String(item.invalidation || "Brak — oceń na wykresie wg własnych reguł"),
                }
          )
        : [];

      const analysis: MistakeAnalysis = {
        headlineTakeaway: String(
          parsed.headlineTakeaway ||
            `Próba ${metricsSnapshot.tradesCount} trade'ów: ${metricsSnapshot.totalR >= 0 ? "+" : ""}${metricsSnapshot.totalR}R (WR ${metricsSnapshot.winRatePct}%).`
        ),
        summary: String(parsed.summary || ""),
        metricsSnapshot,
        topMistakes,
        setupActions,
        nextSessionRules: Array.isArray(parsed.nextSessionRules)
          ? parsed.nextSessionRules.map((r) => String(r))
          : [],
      };

      return NextResponse.json({
        analysis,
        modelUsed: geminiRes.modelUsed,
        analyzedCount: trades.length,
      });
    }

    const current = await readState();
    const merged: JournalState = {
      defaultTaxRatePct: Number.isFinite(Number(body?.defaultTaxRatePct))
        ? Number(body.defaultTaxRatePct)
        : current.defaultTaxRatePct,
      setups: Array.isArray(body?.setups)
        ? body.setups.map((s: unknown) => String(s).trim().toLowerCase()).filter(Boolean)
        : current.setups,
      noTradeDays:
        body && Object.prototype.hasOwnProperty.call(body, "noTradeDays")
          ? normalizeNoTradeDays(body.noTradeDays)
          : current.noTradeDays,
      accountTypes: Array.isArray(body?.accountTypes)
        ? body.accountTypes
        : current.accountTypes,
      accounts: Array.isArray(body?.accounts) ? body.accounts : current.accounts,
      payouts: Array.isArray(body?.payouts)
        ? normalizePayouts(body.payouts)
        : current.payouts,
      trades: Array.isArray(body?.trades) ? body.trades : current.trades,
      updatedAt: new Date().toISOString(),
    };

    const saved = await writeState(merged);
    await dispatchJournalAlerts(saved);
    return NextResponse.json(saved);
  } catch (e: unknown) {
    if (e instanceof RedisConfigError) {
      return NextResponse.json({ error: e.message }, { status: 503 });
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Błąd zapisu lub analizy journala." },
      { status: 500 }
    );
  }
}
