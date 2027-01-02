"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { SPREADSHEET_SETUPS } from "../data/journalSeed";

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
  consistencyLimitPct?: number;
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
  setups?: string[];
  noTradeDays?: Record<string, string[]>;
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
  headlineTakeaway?: string;
  metricsSnapshot?: AnalysisMetricsSnapshot;
  topMistakes: Array<string | MistakeItem>;
  setupActions: Array<string | SetupPlaybookItem>;
  nextSessionRules: string[];
};

export type JournalTab = "dashboard" | "trades" | "payouts" | "ai";

const DAILY_CAP_R = 5;
const NOTRADE_STORAGE_KEY = "mnq_journal_notrade_v1";
const PAYOUT_YEAR = "2027";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const PRESET_BANK_HOLIDAYS: Record<2026 | 2027, Array<{ month: string; day: string }>> = {
  2026: [
    { month: "January", day: "1" },
    { month: "January", day: "19" },
    { month: "April", day: "3" },
    { month: "May", day: "25" },
    { month: "June", day: "19" },
    { month: "July", day: "3" },
    { month: "September", day: "7" },
    { month: "November", day: "26" },
    { month: "December", day: "25" },
  ],
  2027: [
    { month: "January", day: "1" },
    { month: "January", day: "18" },
    { month: "March", day: "26" },
    { month: "May", day: "31" },
    { month: "June", day: "18" },
    { month: "July", day: "5" },
    { month: "September", day: "6" },
    { month: "November", day: "25" },
    { month: "December", day: "24" },
  ],
};

const CARD =
  "w-full min-w-0 rounded-2xl border border-white/10 bg-[#0e1420]/90 p-3.5 shadow-lg shadow-black/20 backdrop-blur-sm sm:p-5";
const SUBCARD =
  "min-w-0 rounded-xl border border-white/10 bg-[#070b12]/90 p-3";
const INPUT =
  "w-full min-w-0 rounded-xl border border-white/15 bg-[#070b12] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-400/60 focus:outline-none sm:text-xs";
const LABEL =
  "mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400";

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function fmt(n: number, digits = 2) {
  if (!Number.isFinite(n)) return "0";
  return n.toLocaleString("pl-PL", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function rrToOutcome(rr: number): TradeOutcome {
  if (rr < 0) return "LOSS";
  if (rr > 0) return "WIN";
  return "BE";
}

function getTodayKeyPL(): string {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Warsaw",
  });
}

function getDefaultPayoutDate2027(): string {
  const today = getTodayKeyPL();
  return today.startsWith(`${PAYOUT_YEAR}-`) ? today : `${PAYOUT_YEAR}-01-02`;
}

function isMonthRevealedForNoTrade(year: number, monthIdx: number, todayKey: string): boolean {
  const [curYear, curMonth1Based] = todayKey.split("-").map(Number);
  if (year < curYear) return true;
  if (year === curYear) return monthIdx + 1 <= curMonth1Based;
  return false;
}

function normalizeMonth(month: string): string {
  const idx = MONTHS.findIndex((m) => m.toLowerCase() === String(month || "").trim().toLowerCase());
  return idx >= 0 ? MONTHS[idx] : "January";
}

function monthIndex(month: string): number {
  const idx = MONTHS.findIndex((m) => m.toLowerCase() === String(month || "").trim().toLowerCase());
  return idx >= 0 ? idx : 0;
}

function parseDayNumber(day?: string): number {
  if (!day) return 0;
  const match = String(day).match(/\d+/);
  return match ? parseInt(match[0], 10) : 0;
}

function noTradeKey(year: number, month: string): string {
  return `${year}-${normalizeMonth(month)}`;
}

function daysInMonthUtc(year: number, monthIdx: number): number {
  return new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
}

function isWeekdayDate(year: number, monthIdx: number, day: number): boolean {
  const maxD = daysInMonthUtc(year, monthIdx);
  if (day < 1 || day > maxD) return false;
  const dow = new Date(Date.UTC(year, monthIdx, day)).getUTCDay();
  return dow !== 0 && dow !== 6;
}

function getCutoffDayForMonth(year: number, monthIdx: number, todayKey: string): number {
  const [curYear, curMonth1Based, curDay] = todayKey.split("-").map(Number);
  const maxInMonth = daysInMonthUtc(year, monthIdx);

  if (year > curYear) return 0;
  if (year === curYear) {
    if (monthIdx + 1 > curMonth1Based) return 0;
    if (monthIdx + 1 === curMonth1Based) return Math.min(curDay, maxInMonth);
  }
  return maxInMonth;
}

function normalizeNoTradeMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const match = k.match(/^(\d{4})[-_\s]([A-Za-z]+)$/);
    if (!match || !Array.isArray(v)) continue;
    const year = Number(match[1]);
    const month = normalizeMonth(match[2]);
    const mIdx = monthIndex(month);
    const list = Array.from(
      new Set(
        v
          .map((d) => parseDayNumber(String(d)))
          .filter((n) => isWeekdayDate(year, mIdx, n))
      )
    )
      .sort((a, b) => a - b)
      .map(String);
    if (list.length > 0) {
      out[`${year}-${month}`] = list;
    }
  }
  return out;
}

function filterPayouts2027(payouts: PayoutEntry[] | undefined): PayoutEntry[] {
  if (!Array.isArray(payouts)) return [];
  return payouts.filter((p) => p.date?.startsWith(`${PAYOUT_YEAR}-`));
}

function readLocalNoTradeMap(): Record<string, string[]> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(NOTRADE_STORAGE_KEY);
    return raw ? normalizeNoTradeMap(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

function writeLocalNoTradeMap(map: Record<string, string[]>) {
  if (typeof window === "undefined") return;
  try {
    const normalized = normalizeNoTradeMap(map);
    window.localStorage.setItem(NOTRADE_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
}

function compareTradesDesc(a: TradeEntry, b: TradeEntry, indexA: number, indexB: number): number {
  if (b.year !== a.year) return b.year - a.year;
  const mDiff = monthIndex(b.month) - monthIndex(a.month);
  if (mDiff !== 0) return mDiff;
  const dDiff = parseDayNumber(b.day) - parseDayNumber(a.day);
  if (dDiff !== 0) return dDiff;
  return indexB - indexA;
}

function applyTrueDashboardCap(list: TradeEntry[], enabled: boolean): TradeEntry[] {
  if (!enabled) return list;

  const dayRunningR = new Map<string, number>();
  const result: TradeEntry[] = [];

  for (const t of list) {
    const key = `${t.year}-${monthIndex(t.month)}-${parseDayNumber(t.day)}`;
    const currentDayR = dayRunningR.get(key) ?? 0;
    const rawRr = Number(t.rr) || 0;

    let effectiveRr = rawRr;
    if (rawRr > 0) {
      const remaining = Math.max(0, DAILY_CAP_R - currentDayR);
      if (remaining <= 0) {
        continue;
      }
      effectiveRr = Math.min(rawRr, remaining);
    }

    result.push({ ...t, rr: effectiveRr });
    dayRunningR.set(key, currentDayR + effectiveRr);
  }

  return result;
}

// Jedyny alert: wyłącznie Flag After Payouts (1 przed maksimum)
function buildAccountAlert(payouts = 0, flagAfterPayouts = 0): string {
  if (flagAfterPayouts > 1 && payouts === flagAfterPayouts - 1) {
    return `🚩 ${payouts}/${flagAfterPayouts} payouts`;
  }
  return "OK";
}

function resolveConsistencyLimit(
  account: AccountEntry,
  accountTypes: AccountTypeSetting[] = []
): number {
  const typeCfg = accountTypes.find((at) => at.name === account.accountType);
  if (typeCfg && Number.isFinite(Number(typeCfg.consistencyLimitPct))) {
    return Number(typeCfg.consistencyLimitPct);
  }
  return Number(account.consistencyLimitPct ?? 30);
}

function calcConsistency(
  account: AccountEntry,
  accountTypes: AccountTypeSetting[] = []
) {
  const limit = resolveConsistencyLimit(account, accountTypes);
  if (account.profit <= 0) {
    return { pct: 0, limit, over: false, label: "Brak zysku" };
  }
  const pct = (account.maxDailyProfit / account.profit) * 100;
  const over = pct > limit;
  return {
    pct,
    limit,
    over,
    label: over ? `${pct.toFixed(0)}% > ${limit}%` : `${pct.toFixed(0)}% / ${limit}%`,
  };
}

function normalizeMistakeItem(item: string | MistakeItem, idx: number): MistakeItem {
  if (typeof item === "string") {
    return {
      title: `Błąd #${idx + 1}`,
      severity: "MEDIUM",
      evidence: "Wynika z rozkładu wyników i notatek w próbce.",
      fix: item,
    };
  }
  const sev = String(item.severity || "MEDIUM").toUpperCase();
  return {
    title: item.title || `Błąd #${idx + 1}`,
    severity: sev === "HIGH" || sev === "MEDIUM" || sev === "LOW" ? sev : "MEDIUM",
    evidence: item.evidence || "",
    fix: item.fix || "",
  };
}

function normalizeSetupPlaybookItem(item: string | SetupPlaybookItem): SetupPlaybookItem {
  if (typeof item === "string") {
    return {
      setup: "MNQ",
      action: "Korekta",
      rationale: item,
      invalidation: "Brak — oceń na wykresie wg własnych reguł",
    };
  }
  return {
    setup: (item.setup || "MNQ").toUpperCase(),
    action: item.action || "Dostosuj",
    rationale: item.rationale || "",
    invalidation: item.invalidation || "Brak — oceń na wykresie wg własnych reguł",
  };
}

function severityBadgeClass(severity: "HIGH" | "MEDIUM" | "LOW"): string {
  if (severity === "HIGH") return "border-rose-500/30 bg-rose-500/10 text-rose-300";
  if (severity === "MEDIUM") return "border-amber-500/30 bg-amber-500/10 text-amber-300";
  return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
}

function EquityChart({ points }: { points: { label: string; value: number }[] }) {
  if (points.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-white/15 px-4 text-center text-xs text-slate-500 sm:h-52">
        Dodaj pierwsze trade&apos;y, aby wygenerować krzywą kapitału (R).
      </div>
    );
  }

  const width = 760;
  const height = 220;
  const padX = 44;
  const padY = 20;

  const values = [0, ...points.map((p) => p.value)];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(1, maxVal - minVal);

  const series = [{ label: "Start", value: 0 }, ...points];
  const stepX = series.length > 1 ? (width - padX * 2) / (series.length - 1) : 0;

  const coords = series.map((p, i) => ({
    x: padX + i * stepX,
    y: height - padY - ((p.value - minVal) / span) * (height - padY * 2),
    ...p,
  }));

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");

  const areaPath =
    `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(height - padY).toFixed(1)} ` +
    `L ${coords[0].x.toFixed(1)} ${(height - padY).toFixed(1)} Z`;

  const last = series[series.length - 1].value;
  const strokeColor = last >= 0 ? "#10b981" : "#f43f5e";

  const yTicks = [0, 0.5, 1].map((t) => ({
    val: minVal + t * span,
    y: height - padY - t * (height - padY * 2),
  }));

  return (
    <div className="w-full overflow-hidden">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-44 w-full sm:h-56"
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
          </linearGradient>
        </defs>
        {yTicks.map((t, idx) => (
          <g key={idx}>
            <line
              x1={padX} y1={t.y} x2={width - 8} y2={t.y}
              stroke="#1e293b" strokeWidth="1" strokeDasharray="3 3"
            />
            <text x={padX - 6} y={t.y + 4} textAnchor="end" fill="#64748b" fontSize="11">
              {t.val.toFixed(1)}R
            </text>
          </g>
        ))}
        <path d={areaPath} fill="url(#eqGrad)" />
        <path
          d={linePath} fill="none" stroke={strokeColor}
          strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export default function JournalSection({
  activeTab,
  onJournalUpdated,
}: {
  activeTab: JournalTab;
  onJournalUpdated?: (nextState: JournalState) => void;
}) {
  const [state, setState] = useState<JournalState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [dashYear, setDashYear] = useState<"ALL" | 2026 | 2027>("ALL");
  const [trueMode, setTrueMode] = useState<boolean>(false);
  const [tradeYear, setTradeYear] = useState<2026 | 2027>(2027);

  const [tMonth, setTMonth] = useState("January");
  const [tDay, setTDay] = useState(String(new Date().getDate()));
  const [tSetup, setTSetup] = useState<string>(SPREADSHEET_SETUPS[0]);
  const [tRr, setTRr] = useState("3");
  const [tNotes, setTNotes] = useState("");

  const [newSetupName, setNewSetupName] = useState("");
  const [showSetupManager, setShowSetupManager] = useState(false);
  const [showNoTradeManager, setShowNoTradeManager] = useState(false);
  const [noTradeMonth, setNoTradeMonth] = useState("January");
  const [noTradeDayInput, setNoTradeDayInput] = useState("");

  const [filterMonth, setFilterMonth] = useState("ALL");
  const [filterSetup, setFilterSetup] = useState("ALL");
  const [filterOutcome, setFilterOutcome] = useState<"ALL" | TradeOutcome>("ALL");
  const [filterQuery, setFilterQuery] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({
    year: 2027 as 2026 | 2027,
    month: "January",
    day: "",
    setup: "bpr",
    rr: "0",
    notes: "",
  });

  const [pAccountId, setPAccountId] = useState("");
  const [pDate, setPDate] = useState(getDefaultPayoutDate2027());
  const [pGross, setPGross] = useState("");
  const [pSplit, setPSplit] = useState("90");
  const [pRate, setPRate] = useState("4.00");
  const [pRateSource, setPRateSource] = useState<string>("ręczny");
  const [fetchingRate, setFetchingRate] = useState(false);
  const [pTax, setPTax] = useState("19");
  const [pInvoice, setPInvoice] = useState("");
  const [editingPayoutId, setEditingPayoutId] = useState<string | null>(null);
  const [payoutDraft, setPayoutDraft] = useState({
    accountId: "",
    date: getDefaultPayoutDate2027(),
    grossUsd: "",
    profitSplitPct: "90",
    usdPlnRate: "4.00",
    taxRatePct: "19",
    invoice: "",
  });

  const [defaultTaxInput, setDefaultTaxInput] = useState("19");

  const [atName, setAtName] = useState("");
  const [atSplit, setAtSplit] = useState("90");
  const [atFlag, setAtFlag] = useState("0");
  const [atCons, setAtCons] = useState("30");
  const [editingTypeId, setEditingTypeId] = useState<string | null>(null);
  const [typeDraft, setTypeDraft] = useState({
    name: "", profitSplitPct: "90", flagAfterPayouts: "0", consistencyLimitPct: "30",
  });

  const [accId, setAccId] = useState("");
  const [accType, setAccType] = useState("50K Eval / PA");
  const [accProfit, setAccProfit] = useState("0");
  const [accMaxDaily, setAccMaxDaily] = useState("0");
  const [accPayouts, setAccPayouts] = useState("0");
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [accountDraft, setAccountDraft] = useState({
    id: "", accountType: "50K Eval / PA", profit: "0", maxDailyProfit: "0", payouts: "0",
  });

  const [aiYear, setAiYear] = useState<"ALL" | 2026 | 2027>(2027);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<MistakeAnalysis | null>(null);
  const [aiMeta, setAiMeta] = useState<string | null>(null);
  const [copiedAi, setCopiedAi] = useState(false);

  async function fetchNbpUsdPlnRate(silent = false) {
    setFetchingRate(true);
    try {
      const res = await fetch("https://api.nbp.pl/api/exchangerates/rates/a/usd/?format=json", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("NBP HTTP error");
      const json = await res.json();
      const rate = Number(json?.rates?.[0]?.mid);
      const effectiveDate = String(json?.rates?.[0]?.effectiveDate || "NBP");
      if (Number.isFinite(rate) && rate > 0) {
        setPRate(rate.toFixed(4));
        setPRateSource(`NBP ${effectiveDate}`);
        if (!silent) {
          setMsg(`Pobrano kurs USD/PLN z NBP: ${rate.toFixed(4)} (${effectiveDate})`);
          setTimeout(() => setMsg(null), 2200);
        }
      }
    } catch {
      if (!silent) {
        setErr("Nie udało się pobrać kursu USD/PLN z NBP — wpisz ręcznie.");
      }
    } finally {
      setFetchingRate(false);
    }
  }

  async function loadJournal() {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/journal", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd ładowania danych.");

      const serverNoTrade = normalizeNoTradeMap(json.noTradeDays);
      writeLocalNoTradeMap(serverNoTrade);

      const normalized: JournalState = {
        ...json,
        noTradeDays: serverNoTrade,
        payouts: filterPayouts2027(json.payouts),
      };
      setState(normalized);
      onJournalUpdated?.(normalized);

      const tax = String(normalized.defaultTaxRatePct ?? 19);
      setPTax(tax);
      setDefaultTaxInput(tax);

      const firstType = (normalized.accountTypes || [])[0];
      if (firstType) {
        setAccType(firstType.name);
      }

      if (Array.isArray(normalized.accounts) && normalized.accounts.length > 0 && !pAccountId) {
        const firstAcc = normalized.accounts[0];
        setPAccountId(firstAcc.id);
        const matchedType = (normalized.accountTypes || []).find(
          (at: AccountTypeSetting) => at.name === firstAcc.accountType
        );
        if (matchedType) setPSplit(String(matchedType.profitSplitPct));
      }
    } catch (e: unknown) {
      const localNoTrade = readLocalNoTradeMap();
      setState((prev) => (prev ? { ...prev, noTradeDays: localNoTrade } : prev));
      setErr(e instanceof Error ? e.message : "Nie udało się połączyć z API.");
    } finally {
      setLoading(false);
    }
  }

  async function saveState(next: JournalState, toast?: string) {
    setSaving(true);
    setErr(null);
    setMsg(null);
    const normalizedNext: JournalState = {
      ...next,
      noTradeDays: normalizeNoTradeMap(next.noTradeDays),
      payouts: filterPayouts2027(next.payouts),
    };
    writeLocalNoTradeMap(normalizedNext.noTradeDays || {});

    try {
      const res = await fetch("/api/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(normalizedNext),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd zapisu.");

      const serverNoTrade = normalizeNoTradeMap(json.noTradeDays);
      writeLocalNoTradeMap(serverNoTrade);

      const nextServerState: JournalState = {
        ...json,
        noTradeDays: serverNoTrade,
        payouts: filterPayouts2027(json.payouts),
      };
      setState(nextServerState);
      onJournalUpdated?.(nextServerState);

      if (toast) {
        setMsg(toast);
        setTimeout(() => setMsg(null), 2200);
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Błąd zapisu.");
    } finally {
      setSaving(false);
    }
  }

  async function restoreSeedTrades() {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch("/api/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "seed_trades" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd przywracania seeda.");
      const serverNoTrade = normalizeNoTradeMap(json.noTradeDays);
      writeLocalNoTradeMap(serverNoTrade);
      const nextServerState: JournalState = {
        ...json,
        noTradeDays: serverNoTrade,
        payouts: filterPayouts2027(json.payouts),
      };
      setState(nextServerState);
      onJournalUpdated?.(nextServerState);
      setMsg("Przywrócono trade'y z journalSeed.ts");
      setTimeout(() => setMsg(null), 2500);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Błąd przywracania seeda.");
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    loadJournal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeTab === "payouts" && pRateSource === "ręczny") {
      fetchNbpUsdPlnRate(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const trades = state?.trades || [];
  const noTradeDays = useMemo(() => normalizeNoTradeMap(state?.noTradeDays), [state?.noTradeDays]);

  const setupList = useMemo(() => {
    if (Array.isArray(state?.setups) && state.setups.length > 0) return state.setups;
    return Array.from(
      new Set([...SPREADSHEET_SETUPS, ...trades.map((t) => t.setup.toLowerCase())])
    );
  }, [state?.setups, trades]);

  const filteredTrades = useMemo(() => {
    const base =
      dashYear === "ALL"
        ? trades
        : trades.filter((t) => Number(t.year) === dashYear);
    return applyTrueDashboardCap(base, trueMode);
  }, [trades, dashYear, trueMode]);

  const stats = useMemo(() => {
    const total = filteredTrades.length;
    const wins = filteredTrades.filter((t) => t.outcome === "WIN").length;
    const losses = filteredTrades.filter((t) => t.outcome === "LOSS").length;
    const be = filteredTrades.filter((t) => t.outcome === "BE").length;
    const totalR = filteredTrades.reduce((s, t) => s + (Number(t.rr) || 0), 0);
    const grossWinR = filteredTrades.filter((t) => t.rr > 0).reduce((s, t) => s + t.rr, 0);
    const grossLossR = Math.abs(
      filteredTrades.filter((t) => t.rr < 0).reduce((s, t) => s + t.rr, 0)
    );
    const pureWinRate = wins + losses > 0 ? (wins / (wins + losses)) * 100 : 0;
    const avgWinR = wins > 0 ? grossWinR / wins : 0;
    const profitFactor = grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? 99 : 0;

    let maxWinStreak = 0, maxLossStreak = 0, curW = 0, curL = 0;
    let runningR = 0, peakR = 0, maxDrawdownR = 0;
    const eqPoints: { label: string; value: number }[] = [];

    for (const t of filteredTrades) {
      if (t.outcome === "WIN") { curW++; curL = 0; }
      else if (t.outcome === "LOSS") { curL++; curW = 0; }
      else { curW = 0; curL = 0; }
      if (curW > maxWinStreak) maxWinStreak = curW;
      if (curL > maxLossStreak) maxLossStreak = curL;

      runningR += Number(t.rr) || 0;
      if (runningR > peakR) peakR = runningR;
      const dd = peakR - runningR;
      if (dd > maxDrawdownR) maxDrawdownR = dd;

      eqPoints.push({
        label: `${t.month.slice(0, 3)} ${t.day || ""}`.trim(),
        value: Number(runningR.toFixed(2)),
      });
    }

    const setupMap = new Map<string, { setup: string; trades: number; wins: number; losses: number; be: number; r: number }>();
    for (const t of filteredTrades) {
      const key = (t.setup || "other").trim().toLowerCase();
      const prev = setupMap.get(key) || { setup: key, trades: 0, wins: 0, losses: 0, be: 0, r: 0 };
      prev.trades += 1;
      if (t.outcome === "WIN") prev.wins += 1;
      else if (t.outcome === "LOSS") prev.losses += 1;
      else prev.be += 1;
      prev.r += Number(t.rr) || 0;
      setupMap.set(key, prev);
    }

    const yearsToCount: Array<2026 | 2027> = dashYear === "ALL" ? [2026, 2027] : [dashYear];
    const sourceTrades =
      dashYear === "ALL"
        ? trades
        : trades.filter((t) => Number(t.year) === dashYear);
    const todayKey = getTodayKeyPL();

    const monthRows = yearsToCount
      .flatMap((y) =>
        MONTHS.map((m, mIdx) => {
          const mt = filteredTrades.filter(
            (t) => Number(t.year) === y && normalizeMonth(t.month) === m
          );
          const mw = mt.filter((t) => t.outcome === "WIN").length;
          const ml = mt.filter((t) => t.outcome === "LOSS").length;
          const mbe = mt.filter((t) => t.outcome === "BE").length;
          const mr = mt.reduce((s, t) => s + (Number(t.rr) || 0), 0);

          const excludedAll = new Set(
            (noTradeDays[noTradeKey(y, m)] || []).map((d) => Number(d))
          );
          const tradedDaysSet = new Set(
            sourceTrades
              .filter((t) => Number(t.year) === y && normalizeMonth(t.month) === m)
              .map((t) => parseDayNumber(t.day))
              .filter((n) => n > 0)
          );

          const hasActivityInMonth = tradedDaysSet.size > 0 || excludedAll.size > 0;
          const cutoffDay = getCutoffDayForMonth(y, mIdx, todayKey);

          let noTradeElapsedCount = 0;
          let zeroTradeDaysCount = 0;

          if (cutoffDay > 0) {
            for (let d = 1; d <= cutoffDay; d++) {
              if (!isWeekdayDate(y, mIdx, d)) continue;
              if (excludedAll.has(d)) {
                noTradeElapsedCount += 1;
                continue;
              }
              if (!hasActivityInMonth) continue;
              if (!tradedDaysSet.has(d)) {
                zeroTradeDaysCount += 1;
              }
            }
          }

          return {
            key: `${y}-${m}`,
            year: y,
            monthIdx: mIdx,
            month: m,
            label: `${m} ${y}`,
            trades: mt.length,
            wins: mw,
            losses: ml,
            be: mbe,
            wr: mw + ml > 0 ? (mw / (mw + ml)) * 100 : 0,
            totalR: mr,
            avgR: mt.length > 0 ? mr / mt.length : 0,
            noTradeDays: noTradeElapsedCount,
            zeroTradeDays: zeroTradeDaysCount,
            hasActivity: mt.length > 0 || noTradeElapsedCount > 0 || zeroTradeDaysCount > 0,
          };
        })
      )
      .sort((a, b) => (b.year !== a.year ? b.year - a.year : b.monthIdx - a.monthIdx));

    const totalZeroTradeDays = monthRows.reduce((s, m) => s + m.zeroTradeDays, 0);
    const totalNoTradeDays = monthRows.reduce((s, m) => s + m.noTradeDays, 0);

    return {
      total, wins, losses, be, totalR, pureWinRate, avgWinR, profitFactor,
      maxDrawdownR, maxWinStreak, maxLossStreak, eqPoints,
      totalZeroTradeDays, totalNoTradeDays,
      setupRows: Array.from(setupMap.values()).sort((a, b) => b.r - a.r),
      monthRows,
    };
  }, [filteredTrades, trades, dashYear, noTradeDays]);

  const payoutRows = useMemo(() => {
    return filterPayouts2027(state?.payouts)
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((p) => {
        const shareUsd = (p.grossUsd * p.profitSplitPct) / 100;
        const taxUsd = shareUsd * (p.taxRatePct / 100);
        const finalUsd = shareUsd - taxUsd;
        const sharePln = shareUsd * p.usdPlnRate;
        const finalPln = sharePln - sharePln * (p.taxRatePct / 100);
        return { ...p, shareUsd, taxUsd, finalUsd, finalPln };
      });
  }, [state?.payouts]);

  const payoutTotals = useMemo(() => {
    return payoutRows.reduce(
      (acc, r) => ({
        count: acc.count + 1,
        grossUsd: acc.grossUsd + r.grossUsd,
        shareUsd: acc.shareUsd + r.shareUsd,
        taxUsd: acc.taxUsd + r.taxUsd,
        finalUsd: acc.finalUsd + r.finalUsd,
        finalPln: acc.finalPln + r.finalPln,
      }),
      { count: 0, grossUsd: 0, shareUsd: 0, taxUsd: 0, finalUsd: 0, finalPln: 0 }
    );
  }, [payoutRows]);

  const normalizedMistakes = useMemo(
    () => (aiResult?.topMistakes || []).map((item, idx) => normalizeMistakeItem(item, idx)),
    [aiResult?.topMistakes]
  );

  const normalizedPlaybook = useMemo(
    () => (aiResult?.setupActions || []).map((item) => normalizeSetupPlaybookItem(item)),
    [aiResult?.setupActions]
  );

  function onSelectPayoutAccount(accountId: string) {
    setPAccountId(accountId);
    if (!state) return;
    const acc = state.accounts.find((a) => a.id === accountId);
    if (!acc) return;
    const typeCfg = state.accountTypes.find((at) => at.name === acc.accountType);
    if (typeCfg) setPSplit(String(typeCfg.profitSplitPct));
  }

  function toggleNoTradeCalendarDay(year: 2026 | 2027, month: string, dayNum: number) {
    if (!state) return;
    const mIdx = monthIndex(month);
    if (!isWeekdayDate(year, mIdx, dayNum)) return;
    const key = noTradeKey(year, month);
    const current = new Set(noTradeDays[key] || []);
    const dayStr = String(dayNum);
    const exists = current.has(dayStr);
    if (exists) current.delete(dayStr);
    else current.add(dayStr);
    const sorted = Array.from(current).sort((a, b) => Number(a) - Number(b));
    const nextMap = { ...noTradeDays };
    if (sorted.length === 0) delete nextMap[key];
    else nextMap[key] = sorted;
    saveState(
      { ...state, noTradeDays: nextMap },
      exists ? `Usunięto no-trade day: ${month} ${dayNum}` : `Zaznaczono no-trade day: ${month} ${dayNum}`
    );
  }

  function addNoTradeDay(year: 2026 | 2027) {
    if (!state) return;
    const dayNum = parseDayNumber(noTradeDayInput);
    const mIdx = monthIndex(noTradeMonth);
    if (!dayNum || !isWeekdayDate(year, mIdx, dayNum)) {
      setErr("Podaj poprawny dzień roboczy (Pn–Pt) dla wybranego miesiąca.");
      return;
    }
    const key = noTradeKey(year, noTradeMonth);
    const current = new Set(noTradeDays[key] || []);
    current.add(String(dayNum));
    const sorted = Array.from(current).sort((a, b) => Number(a) - Number(b));
    const nextMap = { ...noTradeDays, [key]: sorted };
    setNoTradeDayInput("");
    saveState({ ...state, noTradeDays: nextMap }, `Dodano no-trade day: ${noTradeMonth} ${dayNum}`);
  }

  function applyPresetHolidays(year: 2026 | 2027) {
    if (!state) return;
    const nextMap: Record<string, string[]> = { ...noTradeDays };
    for (const item of PRESET_BANK_HOLIDAYS[year]) {
      const mIdx = monthIndex(item.month);
      const dayNum = parseDayNumber(item.day);
      if (!isWeekdayDate(year, mIdx, dayNum)) continue;
      const key = noTradeKey(year, item.month);
      const set = new Set(nextMap[key] || []);
      set.add(String(dayNum));
      nextMap[key] = Array.from(set).sort((a, b) => Number(a) - Number(b));
    }
    saveState({ ...state, noTradeDays: nextMap }, `Załadowano bank holidays CME/USD dla ${year}`);
  }

  function clearNoTradeMonth(year: 2026 | 2027, month: string) {
    if (!state) return;
    const key = noTradeKey(year, month);
    const nextMap = { ...noTradeDays };
    delete nextMap[key];
    saveState({ ...state, noTradeDays: nextMap }, `Wyczyszczono no-trade dla ${month} ${year}`);
  }

  function removeNoTradeDay(year: 2026 | 2027, month: string, day: string) {
    if (!state) return;
    const key = noTradeKey(year, month);
    const nextList = (noTradeDays[key] || []).filter((d) => d !== day);
    const nextMap = { ...noTradeDays };
    if (nextList.length === 0) delete nextMap[key];
    else nextMap[key] = nextList;
    saveState({ ...state, noTradeDays: nextMap }, `Usunięto no-trade day: ${month} ${day}`);
  }

  function addSetup() {
    if (!state) return;
    const clean = newSetupName.trim().toLowerCase();
    if (!clean) return;
    if (setupList.includes(clean)) {
      setErr(`Setup "${clean}" już istnieje.`);
      return;
    }
    const nextSetups = [...setupList, clean];
    setNewSetupName("");
    setTSetup(clean);
    saveState({ ...state, setups: nextSetups }, `Dodano setup: ${clean}`);
  }

  function removeSetup(name: string) {
    if (!state) return;
    const used = trades.filter((t) => t.setup.trim().toLowerCase() === name.toLowerCase()).length;
    if (used > 0) {
      setErr(`Nie można usunąć "${name}" — użyty w ${used} trade'ach.`);
      return;
    }
    const nextSetups = setupList.filter((s) => s !== name);
    if (tSetup === name && nextSetups.length > 0) setTSetup(nextSetups[0]);
    saveState({ ...state, setups: nextSetups }, `Usunięto setup: ${name}`);
  }

  function addTrade(year: 2026 | 2027) {
    if (!state) return;
    const parsedRr = parseFloat(tRr.replace(",", "."));
    const rr = Number.isFinite(parsedRr) ? parsedRr : 0;
    const entry: TradeEntry = {
      id: uid(),
      year,
      month: normalizeMonth(tMonth),
      day: tDay.trim(),
      setup: tSetup,
      rr,
      outcome: rrToOutcome(rr),
      notes: tNotes.trim(),
    };
    saveState({ ...state, setups: setupList, trades: [...state.trades, entry] }, `Trade dodany (${year})`);
    setTNotes("");
  }

  function startEdit(t: TradeEntry) {
    setEditingId(t.id);
    setEditDraft({
      year: t.year,
      month: normalizeMonth(t.month),
      day: t.day || "",
      setup: t.setup.toLowerCase(),
      rr: String(t.rr),
      notes: t.notes || "",
    });
  }

  function saveEdit(id: string) {
    if (!state) return;
    const parsedRr = parseFloat(editDraft.rr.replace(",", "."));
    const rr = Number.isFinite(parsedRr) ? parsedRr : 0;
    const nextTrades = state.trades.map((t) =>
      t.id === id
        ? {
            ...t,
            year: editDraft.year,
            month: normalizeMonth(editDraft.month),
            day: editDraft.day.trim(),
            setup: editDraft.setup,
            rr,
            outcome: rrToOutcome(rr),
            notes: editDraft.notes.trim(),
          }
        : t
    );
    setEditingId(null);
    saveState({ ...state, trades: nextTrades }, "Trade zaktualizowany");
  }

  function deleteTrade(id: string) {
    if (!state) return;
    if (editingId === id) setEditingId(null);
    saveState({ ...state, trades: state.trades.filter((t) => t.id !== id) }, "Trade usunięty");
  }

  function exportJson() {
    if (!state) return;
    const payload: JournalState = { ...state, payouts: filterPayouts2027(state.payouts) };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mnq-journal-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importJson(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as JournalState;
      if (!Array.isArray(parsed.trades)) throw new Error("Niepoprawny plik backupu.");
      await saveState(
        {
          defaultTaxRatePct: Number(parsed.defaultTaxRatePct) || 19,
          setups: Array.isArray(parsed.setups) ? parsed.setups : setupList,
          noTradeDays: normalizeNoTradeMap(parsed.noTradeDays),
          accountTypes: Array.isArray(parsed.accountTypes) ? parsed.accountTypes : [],
          accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
          payouts: filterPayouts2027(parsed.payouts),
          trades: parsed.trades,
          updatedAt: new Date().toISOString(),
        },
        "Backup przywrócony"
      );
    } catch (errFile: unknown) {
      setErr(errFile instanceof Error ? errFile.message : "Błąd importu JSON.");
    }
  }

  function saveDefaultTax() {
    if (!state) return;
    const tax = parseFloat(defaultTaxInput.replace(",", ".")) || 0;
    saveState({ ...state, defaultTaxRatePct: tax }, "Zapisano Default Tax Rate");
  }

  function addAccountType() {
    if (!state || !atName.trim()) return;
    const entry: AccountTypeSetting = {
      id: uid(),
      name: atName.trim(),
      profitSplitPct: parseFloat(atSplit) || 90,
      flagAfterPayouts: Math.max(0, parseInt(atFlag, 10) || 0),
      consistencyLimitPct: parseFloat(atCons) || 30,
    };
    saveState({ ...state, accountTypes: [...state.accountTypes, entry] }, "Typ konta dodany");
    setAtName("");
  }

  function startEditType(at: AccountTypeSetting) {
    setEditingTypeId(at.id);
    setTypeDraft({
      name: at.name,
      profitSplitPct: String(at.profitSplitPct),
      flagAfterPayouts: String(at.flagAfterPayouts),
      consistencyLimitPct: String(at.consistencyLimitPct),
    });
  }

  function saveEditType(id: string) {
    if (!state || !typeDraft.name.trim()) return;
    const oldType = state.accountTypes.find((t) => t.id === id);
    const nextName = typeDraft.name.trim();
    const nextConsLimit = parseFloat(typeDraft.consistencyLimitPct) || 30;
    const nextFlagAfter = Math.max(0, parseInt(typeDraft.flagAfterPayouts, 10) || 0);
    const nextTypes = state.accountTypes.map((t) =>
      t.id === id
        ? {
            ...t,
            name: nextName,
            profitSplitPct: parseFloat(typeDraft.profitSplitPct) || 90,
            flagAfterPayouts: nextFlagAfter,
            consistencyLimitPct: nextConsLimit,
          }
        : t
    );
    const nextAccounts = oldType
      ? state.accounts.map((a) =>
          a.accountType === oldType.name
            ? {
                ...a,
                accountType: nextName,
                consistencyLimitPct: nextConsLimit,
                alert: buildAccountAlert(a.payouts, nextFlagAfter),
              }
            : a
        )
      : state.accounts;
    if (accType === oldType?.name) setAccType(nextName);
    setEditingTypeId(null);
    saveState({ ...state, accountTypes: nextTypes, accounts: nextAccounts }, "Typ konta zaktualizowany");
  }

  function deleteAccountType(id: string) {
    if (!state) return;
    const target = state.accountTypes.find((t) => t.id === id);
    if (target && state.accounts.some((a) => a.accountType === target.name)) {
      setErr(`Nie można usunąć "${target.name}" — przypisany do konta.`);
      return;
    }
    if (editingTypeId === id) setEditingTypeId(null);
    saveState({ ...state, accountTypes: state.accountTypes.filter((t) => t.id !== id) }, "Typ konta usunięty");
  }

  function addAccount() {
    if (!state || !accId.trim()) return;
    const cleanId = accId.trim();
    if (state.accounts.some((a) => a.id === cleanId)) {
      setErr(`Konto "${cleanId}" już istnieje.`);
      return;
    }
    const profit = parseFloat(accProfit) || 0;
    const maxDailyProfit = parseFloat(accMaxDaily) || 0;
    const payouts = parseInt(accPayouts, 10) || 0;
    const typeCfg = state.accountTypes.find((at) => at.name === accType);
    const consLimit = Number(typeCfg?.consistencyLimitPct ?? 30);
    const flagAfter = Math.max(0, Number(typeCfg?.flagAfterPayouts ?? 0));
    const entry: AccountEntry = {
      id: cleanId,
      accountType: accType,
      consistencyLimitPct: consLimit,
      profit,
      maxDailyProfit,
      payouts,
      alert: buildAccountAlert(payouts, flagAfter),
    };
    const nextState = { ...state, accounts: [...state.accounts, entry] };
    if (!pAccountId) {
      setPAccountId(entry.id);
      if (typeCfg) setPSplit(String(typeCfg.profitSplitPct));
    }
    saveState(nextState, "Konto dodane");
    setAccId("");
  }

  function startEditAccount(a: AccountEntry) {
    setEditingAccountId(a.id);
    setAccountDraft({
      id: a.id,
      accountType: a.accountType,
      profit: String(a.profit),
      maxDailyProfit: String(a.maxDailyProfit),
      payouts: String(a.payouts),
    });
  }

  function saveEditAccount(originalId: string) {
    if (!state || !accountDraft.id.trim()) return;
    const nextId = accountDraft.id.trim();
    if (nextId !== originalId && state.accounts.some((a) => a.id === nextId)) {
      setErr(`Konto "${nextId}" już istnieje.`);
      return;
    }
    const existing = state.accounts.find((a) => a.id === originalId);
    const profit = parseFloat(accountDraft.profit) || 0;
    const maxDailyProfit = parseFloat(accountDraft.maxDailyProfit) || 0;
    const payouts = parseInt(accountDraft.payouts, 10) || 0;
    const typeCfg = state.accountTypes.find((at) => at.name === accountDraft.accountType);
    const consLimit = Number(typeCfg?.consistencyLimitPct ?? existing?.consistencyLimitPct ?? 30);
    const flagAfter = Math.max(0, Number(typeCfg?.flagAfterPayouts ?? 0));
    const nextAccounts = state.accounts.map((a) =>
      a.id === originalId
        ? {
            ...a,
            id: nextId,
            accountType: accountDraft.accountType,
            consistencyLimitPct: consLimit,
            profit,
            maxDailyProfit,
            payouts,
            alert: buildAccountAlert(payouts, flagAfter),
          }
        : a
    );
    const nextPayouts = filterPayouts2027(state.payouts).map((p) =>
      p.accountId === originalId ? { ...p, accountId: nextId } : p
    );
    if (pAccountId === originalId) setPAccountId(nextId);
    setEditingAccountId(null);
    saveState({ ...state, accounts: nextAccounts, payouts: nextPayouts }, "Konto zaktualizowane");
  }

  function deleteAccount(id: string) {
    if (!state) return;
    if (editingAccountId === id) setEditingAccountId(null);
    const nextAccounts = state.accounts.filter((a) => a.id !== id);
    if (pAccountId === id) setPAccountId(nextAccounts[0]?.id || "");
    saveState({ ...state, accounts: nextAccounts }, "Konto usunięte");
  }

  function addPayout() {
    if (!state) return;
    const grossUsd = parseFloat(pGross.replace(",", ".")) || 0;
    if (grossUsd <= 0) return;
    const targetAccId = pAccountId || state.accounts[0]?.id || "ACC-1";
    const safeDate = pDate?.startsWith(`${PAYOUT_YEAR}-`) ? pDate : getDefaultPayoutDate2027();
    const entry: PayoutEntry = {
      id: uid(),
      accountId: targetAccId,
      date: safeDate,
      grossUsd,
      profitSplitPct: parseFloat(pSplit) || 90,
      usdPlnRate: parseFloat(pRate.replace(",", ".")) || 4,
      taxRatePct: parseFloat(pTax) || state.defaultTaxRatePct,
      invoice: pInvoice.trim(),
    };

    // Automatyczna inkrementacja licznika wypłat na wybranym koncie
    const nextAccounts = state.accounts.map((a) => {
      if (a.id !== targetAccId) return a;
      const nextPayoutsCount = (Number(a.payouts) || 0) + 1;
      const typeCfg = state.accountTypes.find((at) => at.name === a.accountType);
      const flagAfter = Math.max(0, Number(typeCfg?.flagAfterPayouts ?? 0));
      return {
        ...a,
        payouts: nextPayoutsCount,
        alert: buildAccountAlert(nextPayoutsCount, flagAfter),
      };
    });

    saveState(
      {
        ...state,
        accounts: nextAccounts,
        payouts: [entry, ...filterPayouts2027(state.payouts)],
      },
      "Payout 2027 dodany (+1 wypłata na koncie)"
    );
    setPGross("");
    setPInvoice("");
  }

  function startEditPayout(p: PayoutEntry) {
    setEditingPayoutId(p.id);
    setPayoutDraft({
      accountId: p.accountId,
      date: p.date?.startsWith(`${PAYOUT_YEAR}-`) ? p.date : getDefaultPayoutDate2027(),
      grossUsd: String(p.grossUsd),
      profitSplitPct: String(p.profitSplitPct),
      usdPlnRate: String(p.usdPlnRate),
      taxRatePct: String(p.taxRatePct),
      invoice: p.invoice || "",
    });
  }

  function saveEditPayout(id: string) {
    if (!state) return;
    const safeDate = payoutDraft.date?.startsWith(`${PAYOUT_YEAR}-`)
      ? payoutDraft.date
      : getDefaultPayoutDate2027();
    const nextPayouts = filterPayouts2027(state.payouts).map((p) =>
      p.id === id
        ? {
            ...p,
            accountId: payoutDraft.accountId,
            date: safeDate,
            grossUsd: parseFloat(payoutDraft.grossUsd.replace(",", ".")) || 0,
            profitSplitPct: parseFloat(payoutDraft.profitSplitPct.replace(",", ".")) || 90,
            usdPlnRate: parseFloat(payoutDraft.usdPlnRate.replace(",", ".")) || 4,
            taxRatePct: parseFloat(payoutDraft.taxRatePct.replace(",", ".")) || state.defaultTaxRatePct,
            invoice: payoutDraft.invoice.trim(),
          }
        : p
    );
    setEditingPayoutId(null);
    saveState({ ...state, payouts: nextPayouts }, "Payout zaktualizowany");
  }

  function deletePayout(id: string) {
    if (!state) return;
    if (editingPayoutId === id) setEditingPayoutId(null);
    saveState(
      { ...state, payouts: filterPayouts2027(state.payouts).filter((p) => p.id !== id) },
      "Payout usunięty"
    );
  }

  async function runAiAnalysis() {
    setAiLoading(true);
    setErr(null);
    setAiResult(null);
    setCopiedAi(false);
    try {
      const res = await fetch("/api/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "analyze_mistakes",
          year: aiYear === "ALL" ? null : aiYear,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd analizy AI.");
      setAiResult(json.analysis);
      setAiMeta(`${json.modelUsed} • ${json.analyzedCount} trade'ów`);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Błąd analizy AI.");
    } finally {
      setAiLoading(false);
    }
  }

  async function copyAiReport() {
    if (!aiResult) return;
    const lines = [
      `MNQ AI Execution Audit (${aiYear})`,
      aiResult.headlineTakeaway || "",
      aiResult.summary ? `Summary: ${aiResult.summary}` : "",
      "",
      "Top Mistakes:",
      ...normalizedMistakes.map(
        (m, i) => `${i + 1}. [${m.severity}] ${m.title} — ${m.evidence} | Fix: ${m.fix}`
      ),
      "",
      "Setup Playbook:",
      ...normalizedPlaybook.map(
        (s) => `- ${s.setup}: ${s.action} (${s.rationale}; Ocena: ${s.invalidation})`
      ),
      "",
      "Next Session Rules:",
      ...(aiResult.nextSessionRules || []).map((r, i) => `${i + 1}. ${r}`),
    ];
    await navigator.clipboard.writeText(lines.join("\n"));
    setCopiedAi(true);
    setTimeout(() => setCopiedAi(false), 1800);
  }

  if (loading && !state) {
    return (
      <div className={`${CARD} p-8 text-center text-sm text-slate-400`}>
        Ładowanie danych journala...
      </div>
    );
  }

  const previewRr = parseFloat(tRr.replace(",", "."));
  const previewOutcome = rrToOutcome(Number.isFinite(previewRr) ? previewRr : 0);
  const todayKeyPL = getTodayKeyPL();

  return (
    <div className="w-full min-w-0 space-y-3.5 sm:space-y-4">
      {(msg || err) && (
        <div
          className={`break-words rounded-2xl border px-4 py-3 text-xs font-medium ${
            err
              ? "border-rose-500/35 bg-rose-500/10 text-rose-200"
              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          {err || msg}
        </div>
      )}

      {activeTab === "dashboard" && (
        <div className="space-y-3.5 sm:space-y-4">
          <div className={CARD}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-bold text-white sm:text-lg">
                  {trueMode ? "True Dashboard (+5R/dzień)" : "Trading Dashboard"}
                </h2>
                <p className="text-[11px] text-slate-400">
                  Krzywa kapitału (R) • Setupy • Podsumowanie miesięczne
                </p>
              </div>

              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                <div className="grid grid-cols-2 rounded-xl bg-[#070b12] p-0.5 text-xs ring-1 ring-white/10">
                  <button
                    type="button"
                    onClick={() => setTrueMode(false)}
                    className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                      !trueMode ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400"
                    }`}
                  >
                    Zwykły
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrueMode(true)}
                    className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                      trueMode ? "bg-amber-500/20 text-amber-300" : "text-slate-400"
                    }`}
                  >
                    True (+5R)
                  </button>
                </div>

                <div className="grid grid-cols-3 rounded-xl bg-[#070b12] p-0.5 text-xs ring-1 ring-white/10">
                  {(["ALL", 2026, 2027] as const).map((y) => (
                    <button
                      key={String(y)}
                      type="button"
                      onClick={() => setDashYear(y)}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold transition ${
                        dashYear === y ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400"
                      }`}
                    >
                      {y === "ALL" ? "All" : y}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-1.5 sm:flex sm:justify-end">
              <button
                type="button"
                onClick={exportJson}
                className="rounded-xl border border-white/10 bg-[#070b12] px-2.5 py-2 text-[11px] font-medium text-slate-300 hover:text-white"
              >
                Eksport
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="rounded-xl border border-cyan-500/25 bg-cyan-500/10 px-2.5 py-2 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20"
              >
                Import
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={restoreSeedTrades}
                className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
              >
                Seed
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json"
                onChange={importJson}
                className="hidden"
              />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {[
                { label: "Total R", value: `${stats.totalR >= 0 ? "+" : ""}${fmt(stats.totalR, 1)} R`, accent: stats.totalR >= 0 ? "text-emerald-400" : "text-rose-400" },
                { label: "Win Rate", value: `${fmt(stats.pureWinRate, 1)}%`, accent: "text-white" },
                { label: "Profit Factor", value: fmt(stats.profitFactor, 2), accent: "text-cyan-300" },
                { label: "Max DD", value: `-${fmt(stats.maxDrawdownR, 1)} R`, accent: "text-rose-400" },
                { label: "Trades", value: `${stats.total} (${stats.wins}W/${stats.losses}L/${stats.be}BE)`, accent: "text-slate-100" },
                { label: "Avg Win", value: `${fmt(stats.avgWinR, 2)} R`, accent: "text-emerald-300" },
                { label: "Streaks", value: `${stats.maxWinStreak}W / ${stats.maxLossStreak}L`, accent: "text-amber-300" },
                { label: "0-Trade Days", value: `${stats.totalZeroTradeDays} dni`, accent: "text-slate-200" },
              ].map((k) => (
                <div key={k.label} className={SUBCARD}>
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                    {k.label}
                  </div>
                  <div className={`mt-1 truncate text-sm font-bold sm:text-base ${k.accent}`}>
                    {k.value}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <section className={CARD}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                Krzywa Kapitału (R) {trueMode ? "• Stop +5R/dzień" : ""}
              </h3>
              <span className="text-[11px] text-slate-400">
                Max DD: <strong className="text-rose-400">-{fmt(stats.maxDrawdownR, 1)} R</strong>
              </span>
            </div>
            <EquityChart points={stats.eqPoints} />
          </section>

          <section className={CARD}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                Prop Overview ({PAYOUT_YEAR})
              </h3>
              <span className="text-[11px] text-slate-400">{payoutTotals.count} wypłat</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className={`${SUBCARD} text-center`}>
                <div className="text-[10px] uppercase text-slate-400">Konta</div>
                <div className="mt-1 text-base font-bold text-white sm:text-lg">
                  {state?.accounts.length || 0}
                </div>
              </div>
              <div className={`${SUBCARD} text-center`}>
                <div className="text-[10px] uppercase text-slate-400">Final USD</div>
                <div className="mt-1 truncate text-sm font-bold text-emerald-400 sm:text-lg">
                  ${fmt(payoutTotals.finalUsd, 0)}
                </div>
              </div>
              <div className={`${SUBCARD} text-center`}>
                <div className="text-[10px] uppercase text-slate-400">Final PLN</div>
                <div className="mt-1 truncate text-sm font-bold text-cyan-300 sm:text-lg">
                  {fmt(payoutTotals.finalPln, 0)} zł
                </div>
              </div>
            </div>
          </section>

          <section className={CARD}>
            <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              Setup Performance
            </h3>

            <div className="space-y-2 md:hidden">
              {stats.setupRows.map((row) => {
                const wr = row.wins + row.losses > 0 ? (row.wins / (row.wins + row.losses)) * 100 : 0;
                return (
                  <div key={row.setup} className={`${SUBCARD} flex items-center justify-between gap-2`}>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold uppercase text-white">{row.setup}</div>
                      <div className="text-[11px] text-slate-400">
                        {row.trades} tr • {row.wins}/{row.losses}/{row.be} • WR {fmt(wr, 0)}%
                      </div>
                    </div>
                    <div className={`shrink-0 text-sm font-bold ${row.r >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                      {row.r >= 0 ? "+" : ""}{fmt(row.r, 1)} R
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="pb-2">Setup</th>
                    <th className="pb-2 text-right">Trades</th>
                    <th className="pb-2 text-right">W / L / BE</th>
                    <th className="pb-2 text-right">WR%</th>
                    <th className="pb-2 text-right">Total R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {stats.setupRows.map((row) => {
                    const wr = row.wins + row.losses > 0 ? (row.wins / (row.wins + row.losses)) * 100 : 0;
                    return (
                      <tr key={row.setup} className="hover:bg-white/[0.03]">
                        <td className="py-2.5 font-semibold uppercase text-slate-100">{row.setup}</td>
                        <td className="py-2.5 text-right text-slate-300">{row.trades}</td>
                        <td className="py-2.5 text-right text-slate-400">{row.wins}/{row.losses}/{row.be}</td>
                        <td className="py-2.5 text-right text-slate-200">{fmt(wr, 1)}%</td>
                        <td className={`py-2.5 text-right font-bold ${row.r >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                          {row.r >= 0 ? "+" : ""}{fmt(row.r, 1)} R
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className={CARD}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                Monthly Summary ({dashYear === "ALL" ? "Wszystkie lata" : dashYear})
              </h3>
              <span className="text-[11px] text-slate-400">
                0-Trade: <strong className="text-slate-200">{stats.totalZeroTradeDays}</strong> • No-Trade: <strong className="text-amber-300">{stats.totalNoTradeDays}</strong>
              </span>
            </div>

            <div className="space-y-2 md:hidden">
              {stats.monthRows
                .filter((m) => m.hasActivity)
                .map((m) => (
                  <div key={m.key} className={`${SUBCARD} flex items-center justify-between gap-2`}>
                    <div>
                      <div className="text-xs font-bold text-white">{m.label}</div>
                      <div className="text-[11px] text-slate-400">
                        {m.trades} tr • {m.wins}W/{m.losses}L/{m.be}BE • 0-Tr {m.zeroTradeDays} • No-Tr {m.noTradeDays}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className={`text-sm font-bold ${m.totalR >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                        {m.totalR >= 0 ? "+" : ""}{fmt(m.totalR, 1)} R
                      </div>
                      <div className="text-[10px] text-slate-400">Avg {fmt(m.avgR, 2)}R</div>
                    </div>
                  </div>
                ))}
              {stats.monthRows.every((m) => !m.hasActivity) && (
                <div className="text-xs text-slate-500">Brak danych w tym okresie.</div>
              )}
            </div>

            <div className="hidden md:block">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="pb-2">Miesiąc</th>
                    <th className="pb-2 text-right">Trades</th>
                    <th className="pb-2 text-right">W</th>
                    <th className="pb-2 text-right">L</th>
                    <th className="pb-2 text-right">BE</th>
                    <th className="pb-2 text-right">0-Tr</th>
                    <th className="pb-2 text-right">No-Tr</th>
                    <th className="pb-2 text-right">WR%</th>
                    <th className="pb-2 text-right">Total R</th>
                    <th className="pb-2 text-right">Avg R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {stats.monthRows
                    .filter((m) => dashYear !== "ALL" || m.hasActivity)
                    .map((m) => (
                      <tr
                        key={m.key}
                        className={!m.hasActivity ? "text-slate-600" : "text-slate-200 hover:bg-white/[0.03]"}
                      >
                        <td className="py-2 font-medium">{m.label}</td>
                        <td className="py-2 text-right">{m.trades}</td>
                        <td className="py-2 text-right text-emerald-400/90">{m.wins}</td>
                        <td className="py-2 text-right text-rose-400/90">{m.losses}</td>
                        <td className="py-2 text-right">{m.be}</td>
                        <td className="py-2 text-right text-slate-300">{m.zeroTradeDays}</td>
                        <td className="py-2 text-right text-amber-300/90">{m.noTradeDays}</td>
                        <td className="py-2 text-right">{m.trades ? `${fmt(m.wr, 1)}%` : "-"}</td>
                        <td className={`py-2 text-right font-semibold ${m.totalR > 0 ? "text-emerald-400" : m.totalR < 0 ? "text-rose-400" : ""}`}>
                          {m.trades ? `${m.totalR >= 0 ? "+" : ""}${fmt(m.totalR, 1)} R` : "-"}
                        </td>
                        <td className="py-2 text-right">{m.trades ? fmt(m.avgR, 2) : "-"}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {activeTab === "trades" && (() => {
        const yearTrades = trades
          .map((t, idx) => ({ t, idx }))
          .filter(({ t }) => Number(t.year) === tradeYear)
          .filter(({ t }) => (filterMonth === "ALL" ? true : normalizeMonth(t.month) === filterMonth))
          .filter(({ t }) => (filterSetup === "ALL" ? true : t.setup.toLowerCase() === filterSetup.toLowerCase()))
          .filter(({ t }) => (filterOutcome === "ALL" ? true : t.outcome === filterOutcome))
          .filter(({ t }) => {
            const q = filterQuery.trim().toLowerCase();
            if (!q) return true;
            return (t.notes || "").toLowerCase().includes(q) || (t.day || "").toLowerCase().includes(q) || t.setup.toLowerCase().includes(q);
          })
          .sort((a, b) => compareTradesDesc(a.t, b.t, a.idx, b.idx))
          .map(({ t }) => t);

        const activeNoTradeSet = new Set(noTradeDays[noTradeKey(tradeYear, noTradeMonth)] || []);
        const activeNoTradeList = Array.from(activeNoTradeSet);
        const yearNoTradeEntries = MONTHS.flatMap((m, mIdx) =>
          (noTradeDays[noTradeKey(tradeYear, m)] || []).map((d) => ({
            month: m,
            monthIdx: mIdx,
            day: d,
            revealed: isMonthRevealedForNoTrade(tradeYear, mIdx, todayKeyPL),
          }))
        );
        const calMonthIdx = monthIndex(noTradeMonth);
        const calMonthRevealed = isMonthRevealedForNoTrade(tradeYear, calMonthIdx, todayKeyPL);
        const calTotalDays = daysInMonthUtc(tradeYear, calMonthIdx);
        const calDays = Array.from({ length: calTotalDays }, (_, idx) => idx + 1);

        return (
          <div className="space-y-3.5 sm:space-y-4">
            <section className={CARD}>
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-white sm:text-sm">
                    Trades
                  </h2>
                  <div className="inline-flex rounded-xl bg-[#070b12] p-0.5 text-xs ring-1 ring-white/10">
                    {([2026, 2027] as const).map((y) => (
                      <button
                        key={y}
                        type="button"
                        onClick={() => {
                          setTradeYear(y);
                          setFilterMonth("ALL");
                        }}
                        className={`rounded-lg px-3 py-1 font-semibold transition ${
                          tradeYear === y
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                            : "text-slate-400 hover:text-white"
                        }`}
                      >
                        {y}
                      </button>
                    ))}
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                      previewOutcome === "WIN"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : previewOutcome === "LOSS"
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-white/10 text-slate-200"
                    }`}
                  >
                    {previewOutcome}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNoTradeManager((v) => !v)}
                    className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
                  >
                    {showNoTradeManager ? "Ukryj no-trade" : `No-trade dni (${yearNoTradeEntries.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSetupManager((v) => !v)}
                    className="rounded-xl border border-white/15 bg-[#070b12] px-3 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-white/5"
                  >
                    {showSetupManager ? "Ukryj setupy" : "Setupy"}
                  </button>
                </div>
              </div>

              {showNoTradeManager && (
                <div className={`${SUBCARD} mb-4 border-amber-500/25`}>
                  <div className="mb-2.5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
                    <label className="block sm:w-44">
                      <span className={LABEL}>Miesiąc</span>
                      <select value={noTradeMonth} onChange={(e) => setNoTradeMonth(e.target.value)} className={INPUT}>
                        {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </label>
                    <label className="block sm:w-28">
                      <span className={LABEL}>Dzień (Pn–Pt)</span>
                      <input value={noTradeDayInput} onChange={(e) => setNoTradeDayInput(e.target.value)} placeholder="25" className={INPUT} />
                    </label>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => addNoTradeDay(tradeYear)}
                      className="rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                    >
                      + Dodaj no-trade
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => applyPresetHolidays(tradeYear)}
                      className="rounded-xl border border-amber-400/35 bg-[#0e1420] px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/15 disabled:opacity-50"
                    >
                      Wstaw święta CME {tradeYear}
                    </button>
                    {activeNoTradeList.length > 0 && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => clearNoTradeMonth(tradeYear, noTradeMonth)}
                        className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        Wyczyść {noTradeMonth.slice(0, 3)}
                      </button>
                    )}
                  </div>

                  <div className="mb-3 rounded-xl border border-white/10 bg-[#0e1420]/70 p-2.5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                      <span className="font-semibold text-amber-200">
                        Kalendarz no-trade — {noTradeMonth} {tradeYear}
                      </span>
                      <span className="text-slate-400">
                        {calMonthRevealed
                          ? "Żółte = dni bez trade'ów / święta (kliknij, aby przełączyć)"
                          : "Przyszły miesiąc — podświetlenie pojawi się po rozpoczęciu miesiąca"}
                      </span>
                    </div>
                    <div className="grid grid-cols-7 gap-1.5 text-center text-[11px]">
                      {calDays.map((d) => {
                        const weekday = isWeekdayDate(tradeYear, calMonthIdx, d);
                        const isMarked = calMonthRevealed && activeNoTradeSet.has(String(d));
                        return (
                          <button
                            key={d}
                            type="button"
                            disabled={!weekday || saving}
                            onClick={() => toggleNoTradeCalendarDay(tradeYear, noTradeMonth, d)}
                            className={`rounded-lg border py-1.5 font-semibold transition ${
                              isMarked
                                ? "border-amber-300 bg-amber-400/25 text-amber-100 ring-1 ring-amber-400/50"
                                : weekday
                                ? "border-white/10 bg-[#070b12] text-slate-300 hover:border-amber-400/40 hover:text-amber-200"
                                : "cursor-not-allowed border-white/5 bg-white/[0.02] text-slate-600"
                            }`}
                          >
                            {d}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mb-2 text-[11px] text-slate-400">
                    Wybrany miesiąc ({noTradeMonth}):{" "}
                    <strong className="text-amber-200">
                      {calMonthRevealed
                        ? activeNoTradeList.join(", ") || "brak"
                        : "ukryte do startu miesiąca"}
                    </strong>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {yearNoTradeEntries.length > 0 ? (
                      yearNoTradeEntries.map(({ month, day, revealed }) => (
                        <span
                          key={`${month}-${day}`}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                            revealed
                              ? day === "1"
                                ? "border-amber-300 bg-amber-400/25 text-amber-100 ring-1 ring-amber-400/40"
                                : "border-amber-400/30 bg-amber-500/10 text-amber-200"
                              : "border-white/10 bg-[#0e1420] text-slate-500"
                          }`}
                        >
                          {month.slice(0, 3)} {day}
                          {!revealed && <span className="text-[9px] uppercase">przyszły</span>}
                          <button
                            type="button"
                            onClick={() => removeNoTradeDay(tradeYear, month, day)}
                            className="text-amber-300/80 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </span>
                      ))
                    ) : (
                      <span className="text-[11px] text-slate-500">
                        Brak dni no-trade / bank holiday dla {tradeYear}.
                      </span>
                    )}
                  </div>
                </div>
              )}

              {showSetupManager && (
                <div className={`${SUBCARD} mb-4`}>
                  <div className="mb-2.5 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      value={newSetupName}
                      onChange={(e) => setNewSetupName(e.target.value)}
                      placeholder="Nowy setup, np. cisd, ifvg"
                      className={`${INPUT} sm:w-56`}
                    />
                    <button
                      type="button"
                      onClick={addSetup}
                      className="rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                    >
                      + Dodaj setup
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {setupList.map((s) => (
                      <span
                        key={s}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#0e1420] px-2.5 py-1 text-[11px] font-semibold uppercase text-slate-200"
                      >
                        {s}
                        <button type="button" onClick={() => removeSetup(s)} className="text-slate-400 hover:text-rose-400">
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-6">
                <label className="block">
                  <span className={LABEL}>Rok</span>
                  <select
                    value={String(tradeYear)}
                    onChange={(e) => {
                      const nextY = Number(e.target.value) as 2026 | 2027;
                      setTradeYear(nextY);
                      setFilterMonth("ALL");
                    }}
                    className={INPUT}
                  >
                    <option value="2027">2027</option>
                    <option value="2026">2026</option>
                  </select>
                </label>
                <label className="block">
                  <span className={LABEL}>Miesiąc</span>
                  <select value={tMonth} onChange={(e) => setTMonth(e.target.value)} className={INPUT}>
                    {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className={LABEL}>Dzień</span>
                  <input value={tDay} onChange={(e) => setTDay(e.target.value)} placeholder="14" className={INPUT} />
                </label>
                <label className="block">
                  <span className={LABEL}>Setup</span>
                  <select value={tSetup} onChange={(e) => setTSetup(e.target.value)} className={`${INPUT} uppercase`}>
                    {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className={LABEL}>RR</span>
                  <input value={tRr} onChange={(e) => setTRr(e.target.value)} placeholder="4.5" className={INPUT} />
                </label>
                <div className="col-span-2 flex items-end sm:col-span-1">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => addTrade(tradeYear)}
                    className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                  >
                    + Dodaj
                  </button>
                </div>
              </div>

              <label className="mt-3 block">
                <span className={LABEL}>Notatki</span>
                <input value={tNotes} onChange={(e) => setTNotes(e.target.value)} placeholder="np. fvg, tdo, 10am ko" className={INPUT} />
              </label>
            </section>

            <section className={CARD}>
              <div className="mb-3 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  MNQ Trades — {tradeYear} ({yearTrades.length})
                </h3>
                <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                  <select value={filterMonth} onChange={(e) => setFilterMonth(e.target.value)} className={INPUT}>
                    <option value="ALL">Miesiące</option>
                    {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <select value={filterSetup} onChange={(e) => setFilterSetup(e.target.value)} className={`${INPUT} uppercase`}>
                    <option value="ALL">Setupy</option>
                    {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                  </select>
                  <select value={filterOutcome} onChange={(e) => setFilterOutcome(e.target.value as "ALL" | TradeOutcome)} className={INPUT}>
                    <option value="ALL">Wynik</option>
                    <option value="WIN">WIN</option>
                    <option value="LOSS">LOSS</option>
                    <option value="BE">BE</option>
                  </select>
                  <input value={filterQuery} onChange={(e) => setFilterQuery(e.target.value)} placeholder="Szukaj..." className={`${INPUT} sm:w-36`} />
                </div>
              </div>

              <div className="space-y-2 md:hidden">
                {yearTrades.map((t) => {
                  const isEditing = editingId === t.id;
                  return (
                    <div key={t.id} className={SUBCARD}>
                      {isEditing ? (
                        <div className="space-y-2">
                          <div className="grid grid-cols-2 gap-2">
                            <select
                              value={String(editDraft.year)}
                              onChange={(e) => setEditDraft((d) => ({ ...d, year: Number(e.target.value) as 2026 | 2027 }))}
                              className={INPUT}
                            >
                              <option value="2027">2027</option>
                              <option value="2026">2026</option>
                            </select>
                            <select value={editDraft.month} onChange={(e) => setEditDraft((d) => ({ ...d, month: e.target.value }))} className={INPUT}>
                              {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                            </select>
                            <input value={editDraft.day} onChange={(e) => setEditDraft((d) => ({ ...d, day: e.target.value }))} className={INPUT} placeholder="Dzień" />
                            <select value={editDraft.setup} onChange={(e) => setEditDraft((d) => ({ ...d, setup: e.target.value }))} className={`${INPUT} uppercase`}>
                              {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                            </select>
                            <input value={editDraft.rr} onChange={(e) => setEditDraft((d) => ({ ...d, rr: e.target.value }))} className={`${INPUT} col-span-2`} placeholder="RR" />
                          </div>
                          <input value={editDraft.notes} onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))} className={INPUT} placeholder="Notatki" />
                          <div className="flex justify-end gap-3 text-xs">
                            <button type="button" onClick={() => saveEdit(t.id)} className="font-bold text-emerald-400">Zapisz</button>
                            <button type="button" onClick={() => setEditingId(null)} className="text-slate-400">Anuluj</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="text-xs font-bold text-white">
                                {t.year} • {t.month} {t.day || ""} •{" "}
                                <span className="uppercase text-emerald-300">{t.setup}</span>
                              </div>
                              {t.notes && <p className="mt-1 break-words text-[11px] text-slate-400">{t.notes}</p>}
                            </div>
                            <div className="shrink-0 text-right">
                              <div className={`text-sm font-bold ${t.rr > 0 ? "text-emerald-400" : t.rr < 0 ? "text-rose-400" : "text-slate-300"}`}>
                                {t.rr > 0 ? `+${t.rr}` : t.rr} R
                              </div>
                              <div className="text-[10px] font-semibold text-slate-400">{t.outcome}</div>
                            </div>
                          </div>
                          <div className="mt-2 flex justify-end gap-4 border-t border-white/5 pt-2 text-[11px]">
                            <button type="button" onClick={() => startEdit(t)} className="font-semibold text-cyan-300">Edytuj</button>
                            <button type="button" onClick={() => deleteTrade(t.id)} className="font-semibold text-rose-400">Usuń</button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 text-[10px] uppercase text-slate-400">
                    <tr>
                      <th className="pb-2">Year</th>
                      <th className="pb-2">Month</th>
                      <th className="pb-2">Day</th>
                      <th className="pb-2">Setup</th>
                      <th className="pb-2 text-right">RR</th>
                      <th className="pb-2 text-center">Wynik</th>
                      <th className="pb-2">Notes</th>
                      <th className="pb-2 text-right">Akcje</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {yearTrades.map((t) => {
                      const isEditing = editingId === t.id;
                      return (
                        <tr key={t.id} className="hover:bg-white/[0.03]">
                          <td className="py-2.5 text-slate-400">
                            {isEditing ? (
                              <select
                                value={String(editDraft.year)}
                                onChange={(e) => setEditDraft((d) => ({ ...d, year: Number(e.target.value) as 2026 | 2027 }))}
                                className={INPUT}
                              >
                                <option value="2027">2027</option>
                                <option value="2026">2026</option>
                              </select>
                            ) : t.year}
                          </td>
                          <td className="py-2.5 text-slate-200">
                            {isEditing ? (
                              <select value={editDraft.month} onChange={(e) => setEditDraft((d) => ({ ...d, month: e.target.value }))} className={INPUT}>
                                {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                              </select>
                            ) : t.month}
                          </td>
                          <td className="py-2.5 text-slate-400">
                            {isEditing ? (
                              <input value={editDraft.day} onChange={(e) => setEditDraft((d) => ({ ...d, day: e.target.value }))} className="w-14 rounded-lg border border-white/15 bg-[#070b12] px-1.5 py-1 text-xs text-white" />
                            ) : (t.day || "-")}
                          </td>
                          <td className="py-2.5 font-semibold uppercase text-slate-200">
                            {isEditing ? (
                              <select value={editDraft.setup} onChange={(e) => setEditDraft((d) => ({ ...d, setup: e.target.value }))} className={`${INPUT} uppercase`}>
                                {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                              </select>
                            ) : t.setup}
                          </td>
                          <td className={`py-2.5 text-right font-bold ${t.rr > 0 ? "text-emerald-400" : t.rr < 0 ? "text-rose-400" : "text-slate-400"}`}>
                            {isEditing ? (
                              <input value={editDraft.rr} onChange={(e) => setEditDraft((d) => ({ ...d, rr: e.target.value }))} className="w-16 rounded-lg border border-white/15 bg-[#070b12] px-1.5 py-1 text-right text-xs text-white" />
                            ) : `${t.rr > 0 ? `+${t.rr}` : t.rr} R`}
                          </td>
                          <td className="py-2.5 text-center">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              t.outcome === "WIN" ? "bg-emerald-500/20 text-emerald-300"
                                : t.outcome === "LOSS" ? "bg-rose-500/20 text-rose-300"
                                : "bg-white/10 text-slate-300"
                            }`}>
                              {t.outcome}
                            </span>
                          </td>
                          <td className="max-w-xs py-2.5 text-slate-400">
                            {isEditing ? (
                              <input value={editDraft.notes} onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))} className={INPUT} />
                            ) : <span className="block truncate">{t.notes || "—"}</span>}
                          </td>
                          <td className="whitespace-nowrap py-2.5 text-right">
                            {isEditing ? (
                              <div className="inline-flex gap-2">
                                <button type="button" onClick={() => saveEdit(t.id)} className="font-semibold text-emerald-400">Zapisz</button>
                                <button type="button" onClick={() => setEditingId(null)} className="text-slate-400">Anuluj</button>
                              </div>
                            ) : (
                              <div className="inline-flex gap-2.5">
                                <button type="button" onClick={() => startEdit(t)} className="text-cyan-300 hover:text-cyan-200">Edytuj</button>
                                <button type="button" onClick={() => deleteTrade(t.id)} className="text-rose-400 hover:text-rose-300">Usuń</button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        );
      })()}

      {activeTab === "payouts" && (
        <div className="space-y-3.5 sm:space-y-4">
          <section className={CARD}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                  A. General Settings
                </div>
                <h2 className="text-sm font-bold text-white sm:text-base">
                  Podatki i alerty (tylko Flag After Payouts: 1 przed max)
                </h2>
              </div>
              <div className="flex items-end gap-2">
                <label className="block flex-1 sm:flex-none">
                  <span className={LABEL}>Default Tax (%)</span>
                  <input value={defaultTaxInput} onChange={(e) => setDefaultTaxInput(e.target.value)} className={`${INPUT} sm:w-28`} />
                </label>
                <button type="button" onClick={saveDefaultTax} className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400">
                  Zapisz
                </button>
              </div>
            </div>
          </section>

          <div className="grid gap-3.5 lg:grid-cols-2 lg:gap-4">
            <section className={CARD}>
              <div className="mb-3">
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                  B. Account Types
                </div>
                <h3 className="text-sm font-bold text-white">Reguły typów kont prop</h3>
              </div>
              <div className="mb-3 grid grid-cols-2 gap-2">
                <label className="col-span-2 block">
                  <span className={LABEL}>Account Type</span>
                  <input value={atName} onChange={(e) => setAtName(e.target.value)} placeholder="np. 150K PA" className={INPUT} />
                </label>
                <label className="block">
                  <span className={LABEL}>Split %</span>
                  <input value={atSplit} onChange={(e) => setAtSplit(e.target.value)} className={INPUT} />
                </label>
                <label className="block">
                  <span className={LABEL}>Consistency % (podgląd)</span>
                  <input value={atCons} onChange={(e) => setAtCons(e.target.value)} className={INPUT} />
                </label>
                <label className="col-span-2 block">
                  <span className={LABEL}>Flag After Payouts (alert przy N-1, 0/1 = brak)</span>
                  <input value={atFlag} onChange={(e) => setAtFlag(e.target.value)} className={INPUT} />
                </label>
                <button type="button" onClick={addAccountType} className="col-span-2 rounded-xl bg-emerald-500/20 px-3 py-2 text-xs font-bold text-emerald-300 ring-1 ring-emerald-400/30 hover:bg-emerald-500/30">
                  + Dodaj typ konta
                </button>
              </div>

              <div className="space-y-2">
                {(state?.accountTypes || []).map((at) => {
                  const isEditing = editingTypeId === at.id;
                  return (
                    <div key={at.id} className={SUBCARD}>
                      {isEditing ? (
                        <div className="space-y-2">
                          <input value={typeDraft.name} onChange={(e) => setTypeDraft((d) => ({ ...d, name: e.target.value }))} className={INPUT} />
                          <div className="grid grid-cols-3 gap-2">
                            <input value={typeDraft.profitSplitPct} onChange={(e) => setTypeDraft((d) => ({ ...d, profitSplitPct: e.target.value }))} className={INPUT} placeholder="Split" />
                            <input value={typeDraft.flagAfterPayouts} onChange={(e) => setTypeDraft((d) => ({ ...d, flagAfterPayouts: e.target.value }))} className={INPUT} placeholder="Flag (0=off)" />
                            <input value={typeDraft.consistencyLimitPct} onChange={(e) => setTypeDraft((d) => ({ ...d, consistencyLimitPct: e.target.value }))} className={INPUT} placeholder="Cons" />
                          </div>
                          <div className="flex justify-end gap-3 text-xs">
                            <button type="button" onClick={() => saveEditType(at.id)} className="font-bold text-emerald-400">Zapisz</button>
                            <button type="button" onClick={() => setEditingTypeId(null)} className="text-slate-400">Anuluj</button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-white">{at.name}</div>
                            <div className="text-[11px] text-slate-400">
                              Split {at.profitSplitPct}% • Flag {at.flagAfterPayouts > 1 ? `1 przed ${at.flagAfterPayouts}` : "OFF"} • Cons {at.consistencyLimitPct}%
                            </div>
                          </div>
                          <div className="flex shrink-0 gap-3 text-[11px]">
                            <button type="button" onClick={() => startEditType(at)} className="font-semibold text-cyan-300">Edytuj</button>
                            <button type="button" onClick={() => deleteAccountType(at.id)} className="font-semibold text-rose-400">Usuń</button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className={CARD}>
              <div className="mb-3">
                <div className="text-[10px] font-bold uppercase tracking-widest text-amber-400">
                  C. Accounts
                </div>
                <h3 className="text-sm font-bold text-white">Konta (auto +1 wypłata przy payout)</h3>
              </div>
              <div className="mb-3 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className={LABEL}>Account ID</span>
                  <input value={accId} onChange={(e) => setAccId(e.target.value)} placeholder="PA-01" className={INPUT} />
                </label>
                <label className="block">
                  <span className={LABEL}>Account Type</span>
                  <select value={accType} onChange={(e) => setAccType(e.target.value)} className={INPUT}>
                    {(state?.accountTypes || []).map((at) => <option key={at.id} value={at.name}>{at.name}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className={LABEL}>Profit ($)</span>
                  <input value={accProfit} onChange={(e) => setAccProfit(e.target.value)} className={INPUT} />
                </label>
                <label className="block">
                  <span className={LABEL}>Max Daily ($)</span>
                  <input value={accMaxDaily} onChange={(e) => setAccMaxDaily(e.target.value)} className={INPUT} />
                </label>
                <label className="col-span-2 block">
                  <span className={LABEL}>Payouts (auto +1 przy dodaniu wypłaty)</span>
                  <input value={accPayouts} onChange={(e) => setAccPayouts(e.target.value)} className={INPUT} />
                </label>
                <button type="button" onClick={addAccount} className="col-span-2 rounded-xl bg-amber-500/20 px-3 py-2 text-xs font-bold text-amber-200 ring-1 ring-amber-400/30 hover:bg-amber-500/30">
                  + Dodaj konto
                </button>
              </div>
              <div className="space-y-2">
                {(state?.accounts || []).map((a) => {
                  const isEditing = editingAccountId === a.id;
                  const c = calcConsistency(a, state?.accountTypes || []);
                  const typeCfg = (state?.accountTypes || []).find((at) => at.name === a.accountType);
                  const flagAfter = Math.max(0, Number(typeCfg?.flagAfterPayouts ?? 0));
                  const payoutFlagged = flagAfter > 1 && a.payouts === flagAfter - 1;
                  const fillPct = Math.min(100, Math.max(0, c.pct));
                  const limitPos = Math.min(100, Math.max(0, c.limit));
                  return (
                    <div key={a.id} className={SUBCARD}>
                      {isEditing ? (
                        <div className="space-y-2">
                          <div className="grid grid-cols-2 gap-2">
                            <input value={accountDraft.id} onChange={(e) => setAccountDraft((d) => ({ ...d, id: e.target.value }))} className={INPUT} placeholder="ID" />
                            <select value={accountDraft.accountType} onChange={(e) => setAccountDraft((d) => ({ ...d, accountType: e.target.value }))} className={INPUT}>
                              {(state?.accountTypes || []).map((at) => <option key={at.id} value={at.name}>{at.name}</option>)}
                            </select>
                            <input value={accountDraft.profit} onChange={(e) => setAccountDraft((d) => ({ ...d, profit: e.target.value }))} className={INPUT} placeholder="Profit" />
                            <input value={accountDraft.maxDailyProfit} onChange={(e) => setAccountDraft((d) => ({ ...d, maxDailyProfit: e.target.value }))} className={INPUT} placeholder="Max Daily" />
                            <input value={accountDraft.payouts} onChange={(e) => setAccountDraft((d) => ({ ...d, payouts: e.target.value }))} className={`${INPUT} col-span-2`} placeholder="Payouts" />
                          </div>
                          <div className="flex justify-end gap-3 text-xs">
                            <button type="button" onClick={() => saveEditAccount(a.id)} className="font-bold text-emerald-400">Zapisz</button>
                            <button type="button" onClick={() => setEditingAccountId(null)} className="text-slate-400">Anuluj</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-2 text-xs">
                            <div>
                              <span className="font-bold text-white">{a.id}</span>
                              <span className="ml-2 text-slate-400">
                                {a.accountType} • {a.payouts} wypłat
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {payoutFlagged && (
                                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                                  🚩 {a.payouts}/{flagAfter}
                                </span>
                              )}
                              <span className="text-slate-400">{c.label}</span>
                            </div>
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                            <span>Profit: <strong className="text-emerald-300">${fmt(a.profit, 0)}</strong></span>
                            <span>Max D: ${fmt(a.maxDailyProfit, 0)}</span>
                          </div>
                          <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className={`h-full transition-all ${c.over ? "bg-amber-400/80" : "bg-emerald-500"}`}
                              style={{ width: `${fillPct}%` }}
                            />
                            <div
                              className="absolute top-0 bottom-0 w-0.5 bg-slate-300"
                              style={{ left: `${limitPos}%` }}
                            />
                          </div>
                          <div className="mt-2 flex justify-end gap-4 text-[11px]">
                            <button type="button" onClick={() => startEditAccount(a)} className="font-semibold text-cyan-300">Edytuj</button>
                            <button type="button" onClick={() => deleteAccount(a.id)} className="font-semibold text-rose-400">Usuń</button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
                {(state?.accounts || []).length === 0 && (
                  <div className="text-xs text-slate-500">Brak dodanych kont.</div>
                )}
              </div>
            </section>
          </div>

          <section className={CARD}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                  PAYOUTS • {PAYOUT_YEAR}
                </div>
                <h3 className="text-sm font-bold text-white sm:text-base">
                  Rejestr wypłat 2027 (auto Split + NBP USD/PLN + licznik konta)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-400">{pRateSource}</span>
                <button
                  type="button"
                  disabled={fetchingRate}
                  onClick={() => fetchNbpUsdPlnRate(false)}
                  className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  {fetchingRate ? "NBP..." : "Pobierz NBP"}
                </button>
              </div>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
              <label className="block min-w-0">
                <span className={LABEL}>Konto</span>
                <select value={pAccountId} onChange={(e) => onSelectPayoutAccount(e.target.value)} className={INPUT}>
                  {(state?.accounts || []).length === 0 ? (
                    <option value="">Brak kont</option>
                  ) : (
                    (state?.accounts || []).map((a) => <option key={a.id} value={a.id}>{a.id}</option>)
                  )}
                </select>
              </label>
              <label className="block min-w-0">
                <span className={LABEL}>Date (2027)</span>
                <input
                  type="date"
                  min={`${PAYOUT_YEAR}-01-01`}
                  max={`${PAYOUT_YEAR}-12-31`}
                  value={pDate}
                  onChange={(e) => setPDate(e.target.value)}
                  className={`${INPUT} min-w-0 max-w-full appearance-none`}
                />
              </label>
              <label className="block min-w-0">
                <span className={LABEL}>Gross ($)</span>
                <input value={pGross} onChange={(e) => setPGross(e.target.value)} placeholder="2500" className={INPUT} />
              </label>
              <label className="block min-w-0">
                <span className={LABEL}>Split % (auto)</span>
                <input value={pSplit} onChange={(e) => setPSplit(e.target.value)} className={INPUT} />
              </label>
              <label className="block min-w-0">
                <span className={LABEL}>USD/PLN (NBP)</span>
                <input
                  value={pRate}
                  onChange={(e) => {
                    setPRate(e.target.value);
                    setPRateSource("ręczny");
                  }}
                  className={INPUT}
                />
              </label>
              <label className="block min-w-0">
                <span className={LABEL}>Invoice</span>
                <input value={pInvoice} onChange={(e) => setPInvoice(e.target.value)} placeholder="INV-01" className={INPUT} />
              </label>
              <div className="col-span-2 flex items-end lg:col-span-2">
                <button type="button" onClick={addPayout} className="w-full rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400">
                  + Dodaj
                </button>
              </div>
            </div>

            <div className="space-y-2 md:hidden">
              {payoutRows.map((r) => {
                const isEditing = editingPayoutId === r.id;
                return (
                  <div key={r.id} className={SUBCARD}>
                    {isEditing ? (
                      <div className="space-y-2">
                        <div className="grid grid-cols-2 gap-2">
                          <select value={payoutDraft.accountId} onChange={(e) => setPayoutDraft((d) => ({ ...d, accountId: e.target.value }))} className={INPUT}>
                            {(state?.accounts || []).map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
                          </select>
                          <input
                            type="date"
                            min={`${PAYOUT_YEAR}-01-01`}
                            max={`${PAYOUT_YEAR}-12-31`}
                            value={payoutDraft.date}
                            onChange={(e) => setPayoutDraft((d) => ({ ...d, date: e.target.value }))}
                            className={`${INPUT} min-w-0 max-w-full appearance-none`}
                          />
                          <input value={payoutDraft.grossUsd} onChange={(e) => setPayoutDraft((d) => ({ ...d, grossUsd: e.target.value }))} className={INPUT} placeholder="Gross" />
                          <input value={payoutDraft.profitSplitPct} onChange={(e) => setPayoutDraft((d) => ({ ...d, profitSplitPct: e.target.value }))} className={INPUT} placeholder="Split %" />
                        </div>
                        <div className="flex justify-end gap-3 text-xs">
                          <button type="button" onClick={() => saveEditPayout(r.id)} className="font-bold text-emerald-400">Zapisz</button>
                          <button type="button" onClick={() => setEditingPayoutId(null)} className="text-slate-400">Anuluj</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-white">{r.accountId}</div>
                            <div className="text-[11px] text-slate-400">
                              {r.date} • Gross ${fmt(r.grossUsd, 0)} ({r.profitSplitPct}%)
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-sm font-bold text-emerald-400">${fmt(r.finalUsd, 0)}</div>
                            <div className="text-[11px] font-semibold text-cyan-300">{fmt(r.finalPln, 0)} zł</div>
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between border-t border-white/5 pt-2 text-[11px]">
                          <span className="text-slate-500">{r.invoice || "—"}</span>
                          <div className="flex gap-4">
                            <button type="button" onClick={() => startEditPayout(r)} className="font-semibold text-cyan-300">Edytuj</button>
                            <button type="button" onClick={() => deletePayout(r.id)} className="font-semibold text-rose-400">Usuń</button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
              <div className="flex items-center justify-between rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5 text-xs font-bold text-white">
                <span>TOTAL ({payoutTotals.count})</span>
                <span className="text-emerald-300">
                  ${fmt(payoutTotals.finalUsd, 0)} / {fmt(payoutTotals.finalPln, 0)} zł
                </span>
              </div>
            </div>

            <div className="hidden md:block">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="py-2">Account</th>
                    <th className="py-2">Date</th>
                    <th className="py-2 text-right">Gross USD</th>
                    <th className="py-2 text-right">Split</th>
                    <th className="py-2 text-right">Share USD</th>
                    <th className="py-2 text-right">Tax ({state?.defaultTaxRatePct}%)</th>
                    <th className="py-2 text-right">Final USD</th>
                    <th className="py-2 text-right">Final PLN</th>
                    <th className="py-2">Invoice</th>
                    <th className="py-2 text-right">Akcje</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {payoutRows.map((r) => {
                    const isEditing = editingPayoutId === r.id;
                    return (
                      <tr key={r.id}>
                        <td className="py-2 font-semibold text-white">
                          {isEditing ? (
                            <select value={payoutDraft.accountId} onChange={(e) => setPayoutDraft((d) => ({ ...d, accountId: e.target.value }))} className={INPUT}>
                              {(state?.accounts || []).map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
                            </select>
                          ) : r.accountId}
                        </td>
                        <td className="py-2 text-slate-400">
                          {isEditing ? (
                            <input
                              type="date"
                              min={`${PAYOUT_YEAR}-01-01`}
                              max={`${PAYOUT_YEAR}-12-31`}
                              value={payoutDraft.date}
                              onChange={(e) => setPayoutDraft((d) => ({ ...d, date: e.target.value }))}
                              className={`${INPUT} min-w-0 max-w-full appearance-none`}
                            />
                          ) : r.date}
                        </td>
                        <td className="py-2 text-right text-slate-200">${fmt(r.grossUsd)}</td>
                        <td className="py-2 text-right text-slate-400">{r.profitSplitPct}%</td>
                        <td className="py-2 text-right text-emerald-300">${fmt(r.shareUsd)}</td>
                        <td className="py-2 text-right text-rose-300">-${fmt(r.taxUsd)}</td>
                        <td className="py-2 text-right font-bold text-emerald-400">${fmt(r.finalUsd)}</td>
                        <td className="py-2 text-right font-bold text-cyan-300">{fmt(r.finalPln)} zł</td>
                        <td className="py-2 text-slate-400">{r.invoice || "—"}</td>
                        <td className="py-2 text-right">
                          {isEditing ? (
                            <div className="inline-flex gap-2">
                              <button type="button" onClick={() => saveEditPayout(r.id)} className="font-semibold text-emerald-400">Zapisz</button>
                              <button type="button" onClick={() => setEditingPayoutId(null)} className="text-slate-400">Anuluj</button>
                            </div>
                          ) : (
                            <div className="inline-flex gap-2">
                              <button type="button" onClick={() => startEditPayout(r)} className="text-cyan-300">Edytuj</button>
                              <button type="button" onClick={() => deletePayout(r.id)} className="text-rose-400">Usuń</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="border-t border-white/15 bg-[#070b12] font-bold text-white">
                    <td className="py-2.5" colSpan={2}>TOTAL ({payoutTotals.count})</td>
                    <td className="py-2.5 text-right">${fmt(payoutTotals.grossUsd)}</td>
                    <td />
                    <td className="py-2.5 text-right text-emerald-300">${fmt(payoutTotals.shareUsd)}</td>
                    <td className="py-2.5 text-right text-rose-300">-${fmt(payoutTotals.taxUsd)}</td>
                    <td className="py-2.5 text-right text-emerald-400">${fmt(payoutTotals.finalUsd)}</td>
                    <td className="py-2.5 text-right text-cyan-300">{fmt(payoutTotals.finalPln)} zł</td>
                    <td colSpan={2} />
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {activeTab === "ai" && (
        <section className={CARD}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-white sm:text-lg">
                AI Analiza Błędów i Notatek
              </h2>
              <p className="text-[11px] text-slate-400">
                Wzorce z notatek, serii W/L i RR.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {aiResult && (
                <button
                  type="button"
                  onClick={copyAiReport}
                  className="rounded-xl border border-white/15 bg-[#070b12] px-3 py-2 text-xs font-semibold text-slate-200"
                >
                  {copiedAi ? "Skopiowano" : "Kopiuj"}
                </button>
              )}
              <select
                value={String(aiYear)}
                onChange={(e) =>
                  setAiYear(e.target.value === "ALL" ? "ALL" : (Number(e.target.value) as 2026 | 2027))
                }
                className={`${INPUT} w-auto`}
              >
                <option value="2026">2026</option>
                <option value="2027">2027</option>
                <option value="ALL">Wszystkie</option>
              </select>
              <button
                type="button"
                disabled={aiLoading}
                onClick={runAiAnalysis}
                className="flex-1 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:flex-none"
              >
                {aiLoading ? "Analizuję..." : "Uruchom analizę AI"}
              </button>
            </div>
          </div>

          {aiMeta && <div className="mt-3 text-[11px] text-slate-500">{aiMeta}</div>}

          {aiResult && (
            <div className="mt-4 space-y-4">
              {aiResult.metricsSnapshot && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  <div className={SUBCARD}>
                    <div className="text-[10px] uppercase text-slate-400">Trades</div>
                    <div className="mt-1 text-base font-bold text-white">{aiResult.metricsSnapshot.tradesCount}</div>
                  </div>
                  <div className={SUBCARD}>
                    <div className="text-[10px] uppercase text-slate-400">Winrate</div>
                    <div className="mt-1 text-base font-bold text-white">{fmt(aiResult.metricsSnapshot.winRatePct, 1)}%</div>
                  </div>
                  <div className={SUBCARD}>
                    <div className="text-[10px] uppercase text-slate-400">Total R</div>
                    <div className={`mt-1 text-base font-bold ${aiResult.metricsSnapshot.totalR >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                      {aiResult.metricsSnapshot.totalR >= 0 ? "+" : ""}{fmt(aiResult.metricsSnapshot.totalR, 2)}R
                    </div>
                  </div>
                  <div className={SUBCARD}>
                    <div className="text-[10px] uppercase text-slate-400">Expectancy</div>
                    <div className="mt-1 text-base font-bold text-cyan-300">
                      {aiResult.metricsSnapshot.expectancyR >= 0 ? "+" : ""}{fmt(aiResult.metricsSnapshot.expectancyR, 2)}R
                    </div>
                  </div>
                  <div className={SUBCARD}>
                    <div className="text-[10px] uppercase text-slate-400">Best Setup</div>
                    <div className="mt-1 truncate text-xs font-bold text-emerald-300">{aiResult.metricsSnapshot.strongestSetup}</div>
                  </div>
                  <div className={SUBCARD}>
                    <div className="text-[10px] uppercase text-slate-400">Leak Setup</div>
                    <div className="mt-1 truncate text-xs font-bold text-rose-300">{aiResult.metricsSnapshot.weakestSetup}</div>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-4">
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-300">Executive Takeaway</div>
                {aiResult.headlineTakeaway && (
                  <div className="mt-1 text-sm font-bold text-white sm:text-base">{aiResult.headlineTakeaway}</div>
                )}
                <p className="mt-2 break-words text-xs leading-relaxed text-slate-200 sm:text-sm">{aiResult.summary}</p>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                {normalizedMistakes.map((m, i) => (
                  <div key={`${m.title}-${i}`} className={`${SUBCARD} border-rose-500/20`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-bold text-white sm:text-sm">{i + 1}. {m.title}</div>
                      <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${severityBadgeClass(m.severity)}`}>
                        {m.severity}
                      </span>
                    </div>
                    {m.evidence && (
                      <p className="mt-2 break-words text-xs text-slate-400">
                        <strong className="text-slate-200">Dowód:</strong> {m.evidence}
                      </p>
                    )}
                    {m.fix && (
                      <p className="mt-2 break-words rounded-lg border border-emerald-500/15 bg-[#0e1420] px-3 py-2 text-xs text-emerald-200">
                        <strong className="text-emerald-400">Korekta:</strong> {m.fix}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
