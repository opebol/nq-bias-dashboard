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
  setups?: string[];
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

export type JournalTab = "dashboard" | "2026" | "2027" | "payouts" | "ai";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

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

function monthIndex(month: string): number {
  const idx = MONTHS.findIndex((m) => m.toLowerCase() === month.trim().toLowerCase());
  return idx >= 0 ? idx : 0;
}

function parseDayNumber(day?: string): number {
  if (!day) return 0;
  const match = day.match(/\d+/);
  return match ? parseInt(match[0], 10) : 0;
}

function compareTradesDesc(a: TradeEntry, b: TradeEntry, indexA: number, indexB: number): number {
  if (b.year !== a.year) return b.year - a.year;
  const mDiff = monthIndex(b.month) - monthIndex(a.month);
  if (mDiff !== 0) return mDiff;
  const dDiff = parseDayNumber(b.day) - parseDayNumber(a.day);
  if (dDiff !== 0) return dDiff;
  return indexB - indexA;
}

function buildAccountAlert(profit: number, maxDailyProfit: number, consLimit: number): string {
  if (profit <= 0) return "OK";
  const ratio = (maxDailyProfit / profit) * 100;
  return ratio > consLimit ? `⚠️ ${ratio.toFixed(0)}% > ${consLimit}%` : "OK";
}

function calcConsistency(account: AccountEntry) {
  const limit = Number(account.consistencyLimitPct) || 30;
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

function getCurrentWeekRange(now = new Date()): { start: Date; end: Date } {
  const local = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = local.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const start = new Date(local);
  start.setDate(local.getDate() + diffToMonday);
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  end.setHours(23, 59, 59, 999);
  return { start, end };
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
      invalidation: "Brak potwierdzenia struktury na sesji NY.",
    };
  }
  return {
    setup: (item.setup || "MNQ").toUpperCase(),
    action: item.action || "Dostosuj",
    rationale: item.rationale || "",
    invalidation: item.invalidation || "",
  };
}

function severityBadgeClass(severity: "HIGH" | "MEDIUM" | "LOW"): string {
  if (severity === "HIGH") return "border-rose-500/40 bg-rose-500/15 text-rose-300";
  if (severity === "MEDIUM") return "border-amber-500/40 bg-amber-500/15 text-amber-300";
  return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
}

function EquityChart({ points }: { points: { label: string; value: number }[] }) {
  if (points.length === 0) {
    return (
      <div className="flex h-48 sm:h-56 items-center justify-center rounded-xl border border-dashed border-slate-800 px-4 text-center text-xs text-slate-500">
        Dodaj pierwsze trade&apos;y, aby wygenerować wykres krzywej kapitału (R).
      </div>
    );
  }

  const width = 760;
  const height = 220;
  const padX = 44;
  const padY = 22;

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

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    val: minVal + t * span,
    y: height - padY - t * (height - padY * 2),
  }));

  return (
    <div className="-mx-2 overflow-x-auto px-2 sm:mx-0 sm:px-0">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-48 w-full min-w-[440px] sm:h-56 sm:min-w-[480px]">
        <defs>
          <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
          </linearGradient>
        </defs>
        {yTicks.map((t, idx) => (
          <g key={idx}>
            <line
              x1={padX} y1={t.y} x2={width - padX / 2} y2={t.y}
              stroke="#1e293b" strokeWidth="1" strokeDasharray="3 3"
            />
            <text x={padX - 8} y={t.y + 4} textAnchor="end" fill="#64748b" fontSize="10">
              {t.val.toFixed(1)}R
            </text>
          </g>
        ))}
        <path d={areaPath} fill="url(#eqGrad)" />
        <path
          d={linePath} fill="none" stroke={strokeColor}
          strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export default function JournalSection({ activeTab }: { activeTab: JournalTab }) {
  const [state, setState] = useState<JournalState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [dashYear, setDashYear] = useState<"ALL" | 2026 | 2027>("ALL");
  const [payoutYear, setPayoutYear] = useState<2026 | 2027>(2026);

  // Trade form
  const [tMonth, setTMonth] = useState("December");
  const [tDay, setTDay] = useState(String(new Date().getDate()));
  const [tSetup, setTSetup] = useState<string>(SPREADSHEET_SETUPS[0]);
  const [tRr, setTRr] = useState("3");
  const [tNotes, setTNotes] = useState("");

  // Setups manager
  const [newSetupName, setNewSetupName] = useState("");
  const [showSetupManager, setShowSetupManager] = useState(false);

  // Trade filters
  const [filterMonth, setFilterMonth] = useState("ALL");
  const [filterSetup, setFilterSetup] = useState("ALL");
  const [filterOutcome, setFilterOutcome] = useState<"ALL" | TradeOutcome>("ALL");
  const [filterQuery, setFilterQuery] = useState("");

  // Trade edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({
    month: "December", day: "", setup: "bpr", rr: "0", notes: "",
  });

  // Payout form & edit
  const [pAccountId, setPAccountId] = useState("");
  const [pDate, setPDate] = useState(
    new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" })
  );
  const [pGross, setPGross] = useState("");
  const [pSplit, setPSplit] = useState("90");
  const [pRate, setPRate] = useState("4.00");
  const [pTax, setPTax] = useState("19");
  const [pInvoice, setPInvoice] = useState("");
  const [editingPayoutId, setEditingPayoutId] = useState<string | null>(null);
  const [payoutDraft, setPayoutDraft] = useState({
    accountId: "", date: "", grossUsd: "", profitSplitPct: "90", usdPlnRate: "4.00", taxRatePct: "19", invoice: "",
  });

  // Tax
  const [defaultTaxInput, setDefaultTaxInput] = useState("19");

  // Account types form & edit
  const [atName, setAtName] = useState("");
  const [atSplit, setAtSplit] = useState("90");
  const [atFlag, setAtFlag] = useState("3");
  const [atCons, setAtCons] = useState("30");
  const [editingTypeId, setEditingTypeId] = useState<string | null>(null);
  const [typeDraft, setTypeDraft] = useState({
    name: "", profitSplitPct: "90", flagAfterPayouts: "3", consistencyLimitPct: "30",
  });

  // Accounts form & edit
  const [accId, setAccId] = useState("");
  const [accType, setAccType] = useState("50K Eval / PA");
  const [accCons, setAccCons] = useState("30");
  const [accProfit, setAccProfit] = useState("0");
  const [accMaxDaily, setAccMaxDaily] = useState("0");
  const [accPayouts, setAccPayouts] = useState("0");
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [accountDraft, setAccountDraft] = useState({
    id: "", accountType: "50K Eval / PA", consistencyLimitPct: "30", profit: "0", maxDailyProfit: "0", payouts: "0",
  });

  // AI
  const [aiYear, setAiYear] = useState<"ALL" | 2026 | 2027>(2026);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<MistakeAnalysis | null>(null);
  const [aiMeta, setAiMeta] = useState<string | null>(null);
  const [copiedAi, setCopiedAi] = useState(false);

  async function loadJournal() {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/journal", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd ładowania danych.");
      setState(json);
      const tax = String(json.defaultTaxRatePct ?? 19);
      setPTax(tax);
      setDefaultTaxInput(tax);
      if (Array.isArray(json.accounts) && json.accounts.length > 0 && !pAccountId) {
        const firstAcc = json.accounts[0];
        setPAccountId(firstAcc.id);
        const matchedType = (json.accountTypes || []).find(
          (at: AccountTypeSetting) => at.name === firstAcc.accountType
        );
        if (matchedType) setPSplit(String(matchedType.profitSplitPct));
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Nie udało się połączyć z API.");
    } finally {
      setLoading(false);
    }
  }

  async function saveState(next: JournalState, toast?: string) {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch("/api/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd zapisu.");
      setState(json);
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
      setState(json);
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

  const trades = state?.trades || [];

  const setupList = useMemo(() => {
    if (Array.isArray(state?.setups) && state.setups.length > 0) return state.setups;
    return Array.from(
      new Set([...SPREADSHEET_SETUPS, ...trades.map((t) => t.setup.toLowerCase())])
    );
  }, [state?.setups, trades]);

  const filteredTrades = useMemo(() => {
    if (dashYear === "ALL") return trades;
    return trades.filter((t) => Number(t.year) === dashYear);
  }, [trades, dashYear]);

  const weekR = useMemo(() => {
    const { start, end } = getCurrentWeekRange();
    return trades.reduce((sum, t) => {
      const mIdx = monthIndex(t.month);
      const dayNum = parseDayNumber(t.day);
      if (!dayNum) return sum;
      const dt = new Date(Number(t.year), mIdx, dayNum, 12, 0, 0);
      if (dt >= start && dt <= end) {
        return sum + (Number(t.rr) || 0);
      }
      return sum;
    }, 0);
  }, [trades]);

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

    const monthRows = MONTHS.map((m) => {
      const mt = filteredTrades.filter((t) => t.month.toLowerCase() === m.toLowerCase());
      const mw = mt.filter((t) => t.outcome === "WIN").length;
      const ml = mt.filter((t) => t.outcome === "LOSS").length;
      const mbe = mt.filter((t) => t.outcome === "BE").length;
      const mr = mt.reduce((s, t) => s + (Number(t.rr) || 0), 0);
      return {
        month: m, trades: mt.length, wins: mw, losses: ml, be: mbe,
        wr: mw + ml > 0 ? (mw / (mw + ml)) * 100 : 0,
        totalR: mr, avgR: mt.length > 0 ? mr / mt.length : 0,
      };
    });

    return {
      total, wins, losses, be, totalR, pureWinRate, avgWinR, profitFactor,
      maxDrawdownR, maxWinStreak, maxLossStreak, eqPoints,
      setupRows: Array.from(setupMap.values()).sort((a, b) => b.r - a.r),
      monthRows,
    };
  }, [filteredTrades]);

  const payoutRows = useMemo(() => {
    return (state?.payouts || [])
      .filter((p) => p.date?.startsWith(String(payoutYear)))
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
  }, [state?.payouts, payoutYear]);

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
      id: uid(), year, month: tMonth, day: tDay.trim(),
      setup: tSetup, rr, outcome: rrToOutcome(rr), notes: tNotes.trim(),
    };
    saveState({ ...state, setups: setupList, trades: [...state.trades, entry] }, "Trade dodany");
    setTNotes("");
  }

  function startEdit(t: TradeEntry) {
    setEditingId(t.id);
    setEditDraft({
      month: t.month, day: t.day || "", setup: t.setup.toLowerCase(),
      rr: String(t.rr), notes: t.notes || "",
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
            month: editDraft.month,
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
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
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
          accountTypes: Array.isArray(parsed.accountTypes) ? parsed.accountTypes : [],
          accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
          payouts: Array.isArray(parsed.payouts) ? parsed.payouts : [],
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
      id: uid(), name: atName.trim(),
      profitSplitPct: parseFloat(atSplit) || 90,
      flagAfterPayouts: parseInt(atFlag, 10) || 3,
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
    const nextTypes = state.accountTypes.map((t) =>
      t.id === id
        ? {
            ...t,
            name: nextName,
            profitSplitPct: parseFloat(typeDraft.profitSplitPct) || 90,
            flagAfterPayouts: parseInt(typeDraft.flagAfterPayouts, 10) || 3,
            consistencyLimitPct: parseFloat(typeDraft.consistencyLimitPct) || 30,
          }
        : t
    );
    const nextAccounts = oldType
      ? state.accounts.map((a) => (a.accountType === oldType.name ? { ...a, accountType: nextName } : a))
      : state.accounts;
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
    const consLimit = parseFloat(accCons) || 30;
    const entry: AccountEntry = {
      id: cleanId, accountType: accType, consistencyLimitPct: consLimit,
      profit, maxDailyProfit, payouts: parseInt(accPayouts, 10) || 0,
      alert: buildAccountAlert(profit, maxDailyProfit, consLimit),
    };
    const nextState = { ...state, accounts: [...state.accounts, entry] };
    if (!pAccountId) {
      setPAccountId(entry.id);
      const typeCfg = state.accountTypes.find((at) => at.name === entry.accountType);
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
      consistencyLimitPct: String(a.consistencyLimitPct),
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
    const profit = parseFloat(accountDraft.profit) || 0;
    const maxDailyProfit = parseFloat(accountDraft.maxDailyProfit) || 0;
    const consLimit = parseFloat(accountDraft.consistencyLimitPct) || 30;
    const nextAccounts = state.accounts.map((a) =>
      a.id === originalId
        ? {
            ...a,
            id: nextId,
            accountType: accountDraft.accountType,
            consistencyLimitPct: consLimit,
            profit,
            maxDailyProfit,
            payouts: parseInt(accountDraft.payouts, 10) || 0,
            alert: buildAccountAlert(profit, maxDailyProfit, consLimit),
          }
        : a
    );
    const nextPayouts = state.payouts.map((p) =>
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
    const entry: PayoutEntry = {
      id: uid(),
      accountId: pAccountId || state.accounts[0]?.id || "ACC-1",
      date: pDate,
      grossUsd,
      profitSplitPct: parseFloat(pSplit) || 90,
      usdPlnRate: parseFloat(pRate.replace(",", ".")) || 4,
      taxRatePct: parseFloat(pTax) || state.defaultTaxRatePct,
      invoice: pInvoice.trim(),
    };
    saveState({ ...state, payouts: [entry, ...state.payouts] }, "Payout dodany");
    setPGross("");
    setPInvoice("");
  }

  function startEditPayout(p: PayoutEntry) {
    setEditingPayoutId(p.id);
    setPayoutDraft({
      accountId: p.accountId,
      date: p.date,
      grossUsd: String(p.grossUsd),
      profitSplitPct: String(p.profitSplitPct),
      usdPlnRate: String(p.usdPlnRate),
      taxRatePct: String(p.taxRatePct),
      invoice: p.invoice || "",
    });
  }

  function saveEditPayout(id: string) {
    if (!state) return;
    const nextPayouts = state.payouts.map((p) =>
      p.id === id
        ? {
            ...p,
            accountId: payoutDraft.accountId,
            date: payoutDraft.date,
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
    saveState({ ...state, payouts: state.payouts.filter((p) => p.id !== id) }, "Payout usunięty");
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
      setAiMeta(`${json.modelUsed} (Gemini only) • ${json.analyzedCount} trade'ów`);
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
        (s) => `- ${s.setup}: ${s.action} (${s.rationale}; Invalidacja: ${s.invalidation})`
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
      <div className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/80 p-8 text-center text-sm text-slate-400">
        Ładowanie danych journala...
      </div>
    );
  }

  const previewRr = parseFloat(tRr.replace(",", "."));
  const previewOutcome = rrToOutcome(Number.isFinite(previewRr) ? previewRr : 0);

  return (
    <div className="space-y-4 sm:space-y-5">
      {(msg || err) && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium break-words ${
            err
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {err || msg}
        </div>
      )}

      {activeTab === "dashboard" && (
        <div className="space-y-4 sm:space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-white sm:text-lg">Trading Dashboard</h2>
              <p className="text-[11px] text-slate-400 sm:text-xs">
                Overall Performance • Krzywa kapitału (R) • Setupy • Monthly Summary
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="grid grid-cols-3 gap-1.5 sm:flex sm:gap-2">
                <button
                  type="button" onClick={exportJson}
                  className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] font-semibold text-slate-200 hover:border-slate-500 sm:px-3 sm:py-1.5 sm:text-xs"
                >
                  Eksport
                </button>
                <button
                  type="button" onClick={() => importInputRef.current?.click()}
                  className="rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-2 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20 sm:px-3 sm:py-1.5 sm:text-xs"
                >
                  Import
                </button>
                <button
                  type="button" disabled={saving} onClick={restoreSeedTrades}
                  className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 sm:px-3 sm:py-1.5 sm:text-xs"
                >
                  Seed
                </button>
              </div>
              <input
                ref={importInputRef} type="file" accept="application/json"
                onChange={importJson} className="hidden"
              />
              <div className="grid grid-cols-3 rounded-xl border border-slate-800 bg-[#0d1320] p-1 text-xs sm:flex">
                {(["ALL", 2026, 2027] as const).map((y) => (
                  <button
                    key={String(y)} type="button" onClick={() => setDashYear(y)}
                    className={`rounded-lg px-2.5 py-1.5 font-semibold transition sm:px-3 ${
                      dashYear === y ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {y === "ALL" ? "Wszystkie" : y}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 sm:grid-cols-4">
            {[
              { label: "Total R", value: `${stats.totalR >= 0 ? "+" : ""}${fmt(stats.totalR, 1)} R`, accent: stats.totalR >= 0 ? "text-emerald-400" : "text-rose-400" },
              { label: "Win Rate (W/W+L)", value: `${fmt(stats.pureWinRate, 1)}%`, accent: "text-white" },
              { label: "Profit Factor", value: fmt(stats.profitFactor, 2), accent: "text-cyan-300" },
              { label: "Max Drawdown", value: `-${fmt(stats.maxDrawdownR, 1)} R`, accent: "text-rose-400" },
              { label: "Total Trades", value: `${stats.total} (${stats.wins}W/${stats.losses}L/${stats.be}BE)`, accent: "text-slate-100" },
              { label: "Avg Win (R)", value: `${fmt(stats.avgWinR, 2)} R`, accent: "text-emerald-300" },
              { label: "Streaks (W / L)", value: `${stats.maxWinStreak} / ${stats.maxLossStreak}`, accent: "text-amber-300" },
              { label: "This Week R", value: `${weekR >= 0 ? "+" : ""}${fmt(weekR, 1)} R`, accent: weekR >= 0 ? "text-emerald-400" : "text-rose-400" },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-slate-800/80 bg-[#0d1320]/90 p-3 sm:rounded-2xl sm:p-4">
                <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400 sm:text-[11px]">{k.label}</div>
                <div className={`mt-1 text-sm font-bold leading-tight sm:mt-1.5 sm:text-lg ${k.accent}`}>{k.value}</div>
              </div>
            ))}
          </div>

          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 sm:text-xs">
                Krzywa Kapitału (Skumulowane R)
              </h3>
              <span className="text-[11px] text-slate-400 sm:text-xs">
                Max DD: <strong className="text-rose-400">-{fmt(stats.maxDrawdownR, 1)} R</strong>
              </span>
            </div>
            <EquityChart points={stats.eqPoints} />
          </section>

          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5 lg:col-span-2">
              <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-300 sm:text-xs">Setup Performance</h3>
              <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[420px] text-left text-xs">
                  <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400 sm:text-[11px]">
                    <tr>
                      <th className="pb-2">Setup</th>
                      <th className="pb-2 text-right">Trades</th>
                      <th className="pb-2 text-right">W / L / BE</th>
                      <th className="pb-2 text-right">WR%</th>
                      <th className="pb-2 text-right">Total R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {stats.setupRows.map((row) => {
                      const wr = row.wins + row.losses > 0 ? (row.wins / (row.wins + row.losses)) * 100 : 0;
                      return (
                        <tr key={row.setup} className="hover:bg-slate-800/30">
                          <td className="whitespace-nowrap py-2.5 font-semibold uppercase text-slate-200">{row.setup}</td>
                          <td className="py-2.5 text-right text-slate-300">{row.trades}</td>
                          <td className="whitespace-nowrap py-2.5 text-right text-slate-400">{row.wins}/{row.losses}/{row.be}</td>
                          <td className="py-2.5 text-right text-slate-200">{fmt(wr, 1)}%</td>
                          <td className={`whitespace-nowrap py-2.5 text-right font-bold ${row.r >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                            {row.r >= 0 ? "+" : ""}{fmt(row.r, 1)} R
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
              <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-300 sm:text-xs">Prop Overview ({payoutYear})</h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 lg:grid-cols-1">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-[10px] uppercase text-slate-400">Konta</div>
                  <div className="mt-1 text-lg font-bold text-white sm:text-xl">{state?.accounts.length || 0}</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-[10px] uppercase text-slate-400">Final Payouts (USD)</div>
                  <div className="mt-1 text-lg font-bold text-emerald-400 sm:text-xl">${fmt(payoutTotals.finalUsd)}</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-[10px] uppercase text-slate-400">Final Payouts (PLN)</div>
                  <div className="mt-1 text-lg font-bold text-cyan-300 sm:text-xl">{fmt(payoutTotals.finalPln)} zł</div>
                </div>
              </div>
            </section>
          </div>

          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
            <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-300 sm:text-xs">
              Monthly Summary ({dashYear === "ALL" ? "Wszystkie lata" : dashYear})
            </h3>
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400 sm:text-[11px]">
                  <tr>
                    <th className="pb-2">Miesiąc</th>
                    <th className="pb-2 text-right">Trades</th>
                    <th className="pb-2 text-right">W</th>
                    <th className="pb-2 text-right">L</th>
                    <th className="pb-2 text-right">BE</th>
                    <th className="pb-2 text-right">WR%</th>
                    <th className="pb-2 text-right">Total R</th>
                    <th className="pb-2 text-right">Avg R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {stats.monthRows.map((m) => (
                    <tr key={m.month} className={m.trades === 0 ? "text-slate-600" : "text-slate-200 hover:bg-slate-800/30"}>
                      <td className="whitespace-nowrap py-2 font-medium">{m.month}</td>
                      <td className="py-2 text-right">{m.trades}</td>
                      <td className="py-2 text-right text-emerald-400/90">{m.wins}</td>
                      <td className="py-2 text-right text-rose-400/90">{m.losses}</td>
                      <td className="py-2 text-right">{m.be}</td>
                      <td className="py-2 text-right">{m.trades ? `${fmt(m.wr, 1)}%` : "-"}</td>
                      <td className={`whitespace-nowrap py-2 text-right font-semibold ${m.totalR > 0 ? "text-emerald-400" : m.totalR < 0 ? "text-rose-400" : ""}`}>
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

      {(activeTab === "2026" || activeTab === "2027") && (() => {
        const yearNum: 2026 | 2027 = activeTab === "2026" ? 2026 : 2027;
        const yearTrades = trades
          .map((t, idx) => ({ t, idx }))
          .filter(({ t }) => Number(t.year) === yearNum)
          .filter(({ t }) => (filterMonth === "ALL" ? true : t.month === filterMonth))
          .filter(({ t }) => (filterSetup === "ALL" ? true : t.setup.toLowerCase() === filterSetup.toLowerCase()))
          .filter(({ t }) => (filterOutcome === "ALL" ? true : t.outcome === filterOutcome))
          .filter(({ t }) => {
            const q = filterQuery.trim().toLowerCase();
            if (!q) return true;
            return (t.notes || "").toLowerCase().includes(q) || (t.day || "").toLowerCase().includes(q) || t.setup.toLowerCase().includes(q);
          })
          .sort((a, b) => compareTradesDesc(a.t, b.t, a.idx, b.idx))
          .map(({ t }) => t);

        return (
          <div className="space-y-4 sm:space-y-5">
            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
              <div className="mb-3.5 flex flex-col gap-2.5 sm:mb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-white sm:text-sm">Dodaj nowy trade — {yearNum}</h2>
                  <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold sm:text-[11px] ${
                    previewOutcome === "WIN" ? "bg-emerald-500/20 text-emerald-300"
                      : previewOutcome === "LOSS" ? "bg-rose-500/20 text-rose-300"
                      : "bg-slate-700/70 text-slate-200"
                  }`}>
                    Wynik: {previewOutcome}
                  </span>
                </div>
                <button
                  type="button" onClick={() => setShowSetupManager((v) => !v)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white sm:w-auto sm:py-1"
                >
                  {showSetupManager ? "Ukryj setupy" : "Zarządzaj setupami"}
                </button>
              </div>

              {showSetupManager && (
                <div className="mb-4 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div className="mb-2.5 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      value={newSetupName} onChange={(e) => setNewSetupName(e.target.value)}
                      placeholder="Nowy setup, np. cisd, ifvg"
                      className="w-full rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white sm:w-56 sm:py-1.5"
                    />
                    <button
                      type="button" onClick={addSetup}
                      className="w-full rounded-lg bg-cyan-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 sm:w-auto sm:py-1.5"
                    >
                      + Dodaj setup
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {setupList.map((s) => (
                      <span key={s} className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-[#0d1320] px-2.5 py-1 text-[11px] font-semibold uppercase text-slate-200">
                        {s}
                        <button type="button" onClick={() => removeSetup(s)} className="text-slate-400 hover:text-rose-400">×</button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 sm:gap-3 sm:grid-cols-5">
                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[11px]">Miesiąc</span>
                  <select value={tMonth} onChange={(e) => setTMonth(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white sm:py-2">
                    {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[11px]">Dzień</span>
                  <input value={tDay} onChange={(e) => setTDay(e.target.value)} placeholder="np. 14" className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white sm:py-2" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[11px]">Setup</span>
                  <select value={tSetup} onChange={(e) => setTSetup(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs uppercase text-white sm:py-2">
                    {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[11px]">RR (-1/0/+R)</span>
                  <input value={tRr} onChange={(e) => setTRr(e.target.value)} placeholder="np. 4.5" className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white sm:py-2" />
                </label>
                <div className="col-span-2 flex items-end sm:col-span-1">
                  <button
                    type="button" disabled={saving} onClick={() => addTrade(yearNum)}
                    className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50 sm:py-2"
                  >
                    + Dodaj trade
                  </button>
                </div>
              </div>

              <label className="mt-3 block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[11px]">Notatki</span>
                <input
                  value={tNotes} onChange={(e) => setTNotes(e.target.value)}
                  placeholder="np. fvg, tdo, 10am ko, błąd: za wczesne wejście"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white sm:py-2"
                />
              </label>
            </section>

            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
              <div className="mb-3 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 sm:text-xs">
                  MNQ Journal — {yearNum} ({yearTrades.length})
                </h3>
                <div className="grid grid-cols-2 gap-2 text-xs sm:flex sm:flex-wrap">
                  <select value={filterMonth} onChange={(e) => setFilterMonth(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-white sm:py-1">
                    <option value="ALL">Miesiące</option>
                    {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <select value={filterSetup} onChange={(e) => setFilterSetup(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 uppercase text-white sm:py-1">
                    <option value="ALL">Setupy</option>
                    {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                  </select>
                  <select value={filterOutcome} onChange={(e) => setFilterOutcome(e.target.value as "ALL" | TradeOutcome)} className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-white sm:py-1">
                    <option value="ALL">Wynik</option>
                    <option value="WIN">WIN</option>
                    <option value="LOSS">LOSS</option>
                    <option value="BE">BE</option>
                  </select>
                  <input value={filterQuery} onChange={(e) => setFilterQuery(e.target.value)} placeholder="Szukaj..." className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-white sm:w-40 sm:py-1" />
                </div>
              </div>

              <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400 sm:text-[11px]">
                    <tr>
                      <th className="pb-2">Month</th>
                      <th className="pb-2">Day</th>
                      <th className="pb-2">Setup</th>
                      <th className="pb-2 text-right">RR</th>
                      <th className="pb-2 text-center">Wynik</th>
                      <th className="pb-2">Notes</th>
                      <th className="pb-2 text-right">Akcje</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {yearTrades.map((t) => {
                      const isEditing = editingId === t.id;
                      return (
                        <tr key={t.id} className="hover:bg-slate-800/30">
                          <td className="whitespace-nowrap py-2.5 text-slate-200">
                            {isEditing ? (
                              <select value={editDraft.month} onChange={(e) => setEditDraft((d) => ({ ...d, month: e.target.value }))} className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-white">
                                {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                              </select>
                            ) : t.month}
                          </td>
                          <td className="whitespace-nowrap py-2.5 text-slate-400">
                            {isEditing ? (
                              <input value={editDraft.day} onChange={(e) => setEditDraft((d) => ({ ...d, day: e.target.value }))} className="w-14 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-white" />
                            ) : (t.day || "-")}
                          </td>
                          <td className="whitespace-nowrap py-2.5 font-semibold uppercase text-slate-200">
                            {isEditing ? (
                              <select value={editDraft.setup} onChange={(e) => setEditDraft((d) => ({ ...d, setup: e.target.value }))} className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs uppercase text-white">
                                {setupList.map((s) => <option key={s} value={s} className="uppercase">{s}</option>)}
                              </select>
                            ) : t.setup}
                          </td>
                          <td className={`whitespace-nowrap py-2.5 text-right font-bold ${t.rr > 0 ? "text-emerald-400" : t.rr < 0 ? "text-rose-400" : "text-slate-400"}`}>
                            {isEditing ? (
                              <input value={editDraft.rr} onChange={(e) => setEditDraft((d) => ({ ...d, rr: e.target.value }))} className="w-16 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-right text-xs text-white" />
                            ) : `${t.rr > 0 ? `+${t.rr}` : t.rr} R`}
                          </td>
                          <td className="whitespace-nowrap py-2.5 text-center">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              t.outcome === "WIN" ? "bg-emerald-500/20 text-emerald-300"
                                : t.outcome === "LOSS" ? "bg-rose-500/20 text-rose-300"
                                : "bg-slate-700/60 text-slate-300"
                            }`}>
                              {t.outcome}
                            </span>
                          </td>
                          <td className="max-w-xs py-2.5 text-slate-400">
                            {isEditing ? (
                              <input value={editDraft.notes} onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))} className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white" />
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
                                <button type="button" onClick={() => startEdit(t)} className="text-cyan-400 hover:text-cyan-300">Edytuj</button>
                                <button type="button" onClick={() => deleteTrade(t.id)} className="text-rose-400/80 hover:text-rose-300">Usuń</button>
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
        <div className="space-y-4 sm:space-y-5">
          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-400 sm:text-[11px]">A. General Settings</div>
                <h2 className="text-sm font-bold text-white sm:text-base">Podatki i parametry globalne</h2>
              </div>
              <div className="flex items-end gap-2">
                <label className="block flex-1 sm:flex-none">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Default Tax Rate (%)</span>
                  <input value={defaultTaxInput} onChange={(e) => setDefaultTaxInput(e.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white sm:w-28" />
                </label>
                <button type="button" onClick={saveDefaultTax} className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400">Zapisz</button>
              </div>
            </div>
          </section>

          <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
            {/* B. Account Types CRUD */}
            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
              <div className="mb-3">
                <div className="text-[10px] font-bold uppercase tracking-widest text-cyan-400 sm:text-[11px]">B. Account Types</div>
                <h3 className="text-sm font-bold text-white">Reguły typów kont prop</h3>
              </div>
              <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="col-span-2 block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Account Type</span>
                  <input value={atName} onChange={(e) => setAtName(e.target.value)} placeholder="np. 150K PA" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Profit Split %</span>
                  <input value={atSplit} onChange={(e) => setAtSplit(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Consistency %</span>
                  <input value={atCons} onChange={(e) => setAtCons(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="col-span-2 block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Flag After Payouts</span>
                  <input value={atFlag} onChange={(e) => setAtFlag(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <button type="button" onClick={addAccountType} className="col-span-2 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 sm:py-1.5">+ Dodaj typ konta</button>
              </div>
              <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[440px] text-left text-xs">
                  <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                    <tr>
                      <th className="py-1.5">Account Type</th>
                      <th className="py-1.5 text-right">Split %</th>
                      <th className="py-1.5 text-right">Flag</th>
                      <th className="py-1.5 text-right">Cons %</th>
                      <th className="py-1.5 text-right">Akcje</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(state?.accountTypes || []).map((at) => {
                      const isEditing = editingTypeId === at.id;
                      return (
                        <tr key={at.id}>
                          <td className="whitespace-nowrap py-2 font-semibold text-white">
                            {isEditing ? (
                              <input value={typeDraft.name} onChange={(e) => setTypeDraft((d) => ({ ...d, name: e.target.value }))} className="w-32 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-white" />
                            ) : at.name}
                          </td>
                          <td className="py-2 text-right text-emerald-300">
                            {isEditing ? (
                              <input value={typeDraft.profitSplitPct} onChange={(e) => setTypeDraft((d) => ({ ...d, profitSplitPct: e.target.value }))} className="w-14 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-right text-xs text-white" />
                            ) : `${at.profitSplitPct}%`}
                          </td>
                          <td className="py-2 text-right text-slate-300">
                            {isEditing ? (
                              <input value={typeDraft.flagAfterPayouts} onChange={(e) => setTypeDraft((d) => ({ ...d, flagAfterPayouts: e.target.value }))} className="w-12 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-right text-xs text-white" />
                            ) : at.flagAfterPayouts}
                          </td>
                          <td className="py-2 text-right text-amber-300">
                            {isEditing ? (
                              <input value={typeDraft.consistencyLimitPct} onChange={(e) => setTypeDraft((d) => ({ ...d, consistencyLimitPct: e.target.value }))} className="w-14 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-right text-xs text-white" />
                            ) : `${at.consistencyLimitPct}%`}
                          </td>
                          <td className="whitespace-nowrap py-2 text-right">
                            {isEditing ? (
                              <div className="inline-flex gap-2">
                                <button type="button" onClick={() => saveEditType(at.id)} className="font-semibold text-emerald-400">Zapisz</button>
                                <button type="button" onClick={() => setEditingTypeId(null)} className="text-slate-400">Anuluj</button>
                              </div>
                            ) : (
                              <div className="inline-flex gap-2">
                                <button type="button" onClick={() => startEditType(at)} className="text-cyan-400 hover:text-cyan-300">Edytuj</button>
                                <button type="button" onClick={() => deleteAccountType(at.id)} className="text-rose-400/80 hover:text-rose-300">Usuń</button>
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

            {/* C. Accounts CRUD + Consistency bar */}
            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
              <div className="mb-3">
                <div className="text-[10px] font-bold uppercase tracking-widest text-amber-400 sm:text-[11px]">C. Accounts</div>
                <h3 className="text-sm font-bold text-white">Konta, pasek consistency i alerty</h3>
              </div>
              <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Account ID</span>
                  <input value={accId} onChange={(e) => setAccId(e.target.value)} placeholder="PA-01" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Account Type</span>
                  <select value={accType} onChange={(e) => setAccType(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5">
                    {(state?.accountTypes || []).map((at) => <option key={at.id} value={at.name}>{at.name}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Consistency %</span>
                  <input value={accCons} onChange={(e) => setAccCons(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Profit (USD)</span>
                  <input value={accProfit} onChange={(e) => setAccProfit(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Max Daily Profit</span>
                  <input value={accMaxDaily} onChange={(e) => setAccMaxDaily(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] uppercase text-slate-400">Payouts</span>
                  <input value={accPayouts} onChange={(e) => setAccPayouts(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
                </label>
                <button type="button" onClick={addAccount} className="col-span-2 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 sm:col-span-3 sm:py-1.5">+ Dodaj konto</button>
              </div>
              <div className="space-y-2.5">
                {(state?.accounts || []).map((a) => {
                  const isEditing = editingAccountId === a.id;
                  const c = calcConsistency(a);
                  const fillPct = Math.min(100, Math.max(0, c.pct));
                  const limitPos = Math.min(100, Math.max(0, c.limit));
                  return (
                    <div key={a.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs">
                      {isEditing ? (
                        <div className="space-y-2">
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                            <input value={accountDraft.id} onChange={(e) => setAccountDraft((d) => ({ ...d, id: e.target.value }))} className="rounded border border-slate-700 bg-[#0d1320] px-2 py-1.5 text-white" placeholder="ID" />
                            <select value={accountDraft.accountType} onChange={(e) => setAccountDraft((d) => ({ ...d, accountType: e.target.value }))} className="rounded border border-slate-700 bg-[#0d1320] px-2 py-1.5 text-white">
                              {(state?.accountTypes || []).map((at) => <option key={at.id} value={at.name}>{at.name}</option>)}
                            </select>
                            <input value={accountDraft.consistencyLimitPct} onChange={(e) => setAccountDraft((d) => ({ ...d, consistencyLimitPct: e.target.value }))} className="rounded border border-slate-700 bg-[#0d1320] px-2 py-1.5 text-white" placeholder="Cons %" />
                            <input value={accountDraft.profit} onChange={(e) => setAccountDraft((d) => ({ ...d, profit: e.target.value }))} className="rounded border border-slate-700 bg-[#0d1320] px-2 py-1.5 text-white" placeholder="Profit" />
                            <input value={accountDraft.maxDailyProfit} onChange={(e) => setAccountDraft((d) => ({ ...d, maxDailyProfit: e.target.value }))} className="rounded border border-slate-700 bg-[#0d1320] px-2 py-1.5 text-white" placeholder="Max Daily" />
                            <input value={accountDraft.payouts} onChange={(e) => setAccountDraft((d) => ({ ...d, payouts: e.target.value }))} className="rounded border border-slate-700 bg-[#0d1320] px-2 py-1.5 text-white" placeholder="Payouts" />
                          </div>
                          <div className="flex justify-end gap-2">
                            <button type="button" onClick={() => saveEditAccount(a.id)} className="font-semibold text-emerald-400">Zapisz</button>
                            <button type="button" onClick={() => setEditingAccountId(null)} className="text-slate-400">Anuluj</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                            <div>
                              <span className="font-bold text-white">{a.id}</span>
                              <span className="ml-2 text-slate-400">{a.accountType}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="text-emerald-300">${fmt(a.profit, 0)}</span>
                              <span className="text-slate-400">Max D: ${fmt(a.maxDailyProfit, 0)}</span>
                              <span className={`font-semibold ${c.over ? "text-rose-400" : "text-emerald-400"}`}>
                                {c.label}
                              </span>
                              <button type="button" onClick={() => startEditAccount(a)} className="text-cyan-400 hover:text-cyan-300">Edytuj</button>
                              <button type="button" onClick={() => deleteAccount(a.id)} className="text-rose-400/80 hover:text-rose-300">Usuń</button>
                            </div>
                          </div>
                          <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                            <div
                              className={`h-full transition-all ${c.over ? "bg-rose-500" : "bg-emerald-500"}`}
                              style={{ width: `${fillPct}%` }}
                            />
                            <div
                              className="absolute top-0 bottom-0 w-0.5 bg-amber-300"
                              style={{ left: `${limitPos}%` }}
                              title={`Limit consistency: ${c.limit}%`}
                            />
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

          {/* PAYOUTS CRUD */}
          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-400 sm:text-[11px]">PAYOUTS</div>
                <h3 className="text-sm font-bold text-white sm:text-base">Rejestr wypłat (USD / PLN)</h3>
              </div>
              <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                {([2026, 2027] as const).map((y) => (
                  <button key={y} type="button" onClick={() => setPayoutYear(y)} className={`rounded-md px-3 py-1 font-semibold ${payoutYear === y ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400"}`}>{y}</button>
                ))}
              </div>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-7">
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase text-slate-400">Konto</span>
                <select value={pAccountId} onChange={(e) => onSelectPayoutAccount(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5">
                  {(state?.accounts || []).length === 0 ? (
                    <option value="">Brak kont (dodaj w C)</option>
                  ) : (
                    (state?.accounts || []).map((a) => (
                      <option key={a.id} value={a.id}>{a.id} ({a.accountType})</option>
                    ))
                  )}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase text-slate-400">Date</span>
                <input type="date" value={pDate} onChange={(e) => setPDate(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase text-slate-400">Gross USD</span>
                <input value={pGross} onChange={(e) => setPGross(e.target.value)} placeholder="2500" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase text-slate-400">Split %</span>
                <input value={pSplit} onChange={(e) => setPSplit(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase text-slate-400">USD/PLN</span>
                <input value={pRate} onChange={(e) => setPRate(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase text-slate-400">Invoice</span>
                <input value={pInvoice} onChange={(e) => setPInvoice(e.target.value)} placeholder="INV-01" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white sm:py-1.5" />
              </label>
              <div className="col-span-2 flex items-end sm:col-span-1">
                <button type="button" onClick={addPayout} className="w-full rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 sm:py-1.5">+ Dodaj</button>
              </div>
            </div>

            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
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
                <tbody className="divide-y divide-slate-800/60">
                  {payoutRows.map((r) => {
                    const isEditing = editingPayoutId === r.id;
                    return (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap py-2 font-semibold text-white">
                          {isEditing ? (
                            <select value={payoutDraft.accountId} onChange={(e) => setPayoutDraft((d) => ({ ...d, accountId: e.target.value }))} className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-white">
                              {(state?.accounts || []).map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
                            </select>
                          ) : r.accountId}
                        </td>
                        <td className="whitespace-nowrap py-2 text-slate-400">
                          {isEditing ? (
                            <input type="date" value={payoutDraft.date} onChange={(e) => setPayoutDraft((d) => ({ ...d, date: e.target.value }))} className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-white" />
                          ) : r.date}
                        </td>
                        <td className="whitespace-nowrap py-2 text-right text-slate-200">
                          {isEditing ? (
                            <input value={payoutDraft.grossUsd} onChange={(e) => setPayoutDraft((d) => ({ ...d, grossUsd: e.target.value }))} className="w-20 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-right text-xs text-white" />
                          ) : `$${fmt(r.grossUsd)}`}
                        </td>
                        <td className="whitespace-nowrap py-2 text-right text-slate-400">
                          {isEditing ? (
                            <input value={payoutDraft.profitSplitPct} onChange={(e) => setPayoutDraft((d) => ({ ...d, profitSplitPct: e.target.value }))} className="w-14 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-right text-xs text-white" />
                          ) : `${r.profitSplitPct}%`}
                        </td>
                        <td className="whitespace-nowrap py-2 text-right text-emerald-300">${fmt(r.shareUsd)}</td>
                        <td className="whitespace-nowrap py-2 text-right text-rose-300">-${fmt(r.taxUsd)}</td>
                        <td className="whitespace-nowrap py-2 text-right font-bold text-emerald-400">${fmt(r.finalUsd)}</td>
                        <td className="whitespace-nowrap py-2 text-right font-bold text-cyan-300">{fmt(r.finalPln)} zł</td>
                        <td className="whitespace-nowrap py-2 text-slate-400">
                          {isEditing ? (
                            <input value={payoutDraft.invoice} onChange={(e) => setPayoutDraft((d) => ({ ...d, invoice: e.target.value }))} className="w-20 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-white" />
                          ) : (r.invoice || "—")}
                        </td>
                        <td className="whitespace-nowrap py-2 text-right">
                          {isEditing ? (
                            <div className="inline-flex gap-2">
                              <button type="button" onClick={() => saveEditPayout(r.id)} className="font-semibold text-emerald-400">Zapisz</button>
                              <button type="button" onClick={() => setEditingPayoutId(null)} className="text-slate-400">Anuluj</button>
                            </div>
                          ) : (
                            <div className="inline-flex gap-2">
                              <button type="button" onClick={() => startEditPayout(r)} className="text-cyan-400 hover:text-cyan-300">Edytuj</button>
                              <button type="button" onClick={() => deletePayout(r.id)} className="text-rose-400/80 hover:text-rose-300">Usuń</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-slate-700 bg-slate-950/60 font-bold text-white">
                    <td className="whitespace-nowrap py-2.5" colSpan={2}>TOTAL ({payoutTotals.count})</td>
                    <td className="whitespace-nowrap py-2.5 text-right">${fmt(payoutTotals.grossUsd)}</td>
                    <td className="py-2.5" />
                    <td className="whitespace-nowrap py-2.5 text-right text-emerald-300">${fmt(payoutTotals.shareUsd)}</td>
                    <td className="whitespace-nowrap py-2.5 text-right text-rose-300">-${fmt(payoutTotals.taxUsd)}</td>
                    <td className="whitespace-nowrap py-2.5 text-right text-emerald-400">${fmt(payoutTotals.finalUsd)}</td>
                    <td className="whitespace-nowrap py-2.5 text-right text-cyan-300">{fmt(payoutTotals.finalPln)} zł</td>
                    <td colSpan={2} />
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {activeTab === "ai" && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-white sm:text-lg">AI Analiza Błędów i Notatek</h2>
              <p className="text-[11px] text-slate-400 sm:text-xs">
                Wyłącznie Gemini (bez wyszukiwania w internecie) • Diagnoza R, setupów ICT/SMC i reguł na sesję NY.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {aiResult && (
                <button
                  type="button" onClick={copyAiReport}
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-slate-500 sm:flex-none sm:px-3.5"
                >
                  {copiedAi ? "Skopiowano" : "Kopiuj raport"}
                </button>
              )}
              <select
                value={String(aiYear)}
                onChange={(e) => setAiYear(e.target.value === "ALL" ? "ALL" : (Number(e.target.value) as 2026 | 2027))}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white sm:flex-none"
              >
                <option value="2026">2026</option>
                <option value="2027">2027</option>
                <option value="ALL">Wszystkie</option>
              </select>
              <button
                type="button" disabled={aiLoading} onClick={runAiAnalysis}
                className="w-full rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-xs font-bold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:opacity-90 disabled:opacity-50 sm:w-auto sm:py-2"
              >
                {aiLoading ? "Analizuję..." : "Uruchom analizę AI"}
              </button>
            </div>
          </div>

          {aiMeta && <div className="mt-3 text-[11px] text-slate-500">{aiMeta}</div>}

          {aiResult && (
            <div className="mt-4 space-y-4 sm:mt-5 sm:space-y-5">
              {aiResult.metricsSnapshot && (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-6">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Trades</div>
                    <div className="mt-1 text-base font-bold text-white">{aiResult.metricsSnapshot.tradesCount}</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Winrate</div>
                    <div className="mt-1 text-base font-bold text-white">{fmt(aiResult.metricsSnapshot.winRatePct, 1)}%</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Total R</div>
                    <div className={`mt-1 text-base font-bold ${aiResult.metricsSnapshot.totalR >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                      {aiResult.metricsSnapshot.totalR >= 0 ? "+" : ""}{fmt(aiResult.metricsSnapshot.totalR, 2)}R
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Expectancy</div>
                    <div className="mt-1 text-base font-bold text-cyan-300">
                      {aiResult.metricsSnapshot.expectancyR >= 0 ? "+" : ""}{fmt(aiResult.metricsSnapshot.expectancyR, 2)}R
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Best Setup</div>
                    <div className="mt-1 truncate text-xs font-bold text-emerald-300">{aiResult.metricsSnapshot.strongestSetup}</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Leak Setup</div>
                    <div className="mt-1 truncate text-xs font-bold text-rose-300">{aiResult.metricsSnapshot.weakestSetup}</div>
                  </div>
                </div>
              )}

              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 sm:p-5">
                <div className="text-[10px] font-bold uppercase tracking-widest text-emerald-300">
                  Executive Takeaway
                </div>
                {aiResult.headlineTakeaway && (
                  <div className="mt-1 text-sm font-bold text-white sm:text-base">
                    {aiResult.headlineTakeaway}
                  </div>
                )}
                <p className="mt-2 text-xs leading-relaxed text-slate-200 sm:text-sm">
                  {aiResult.summary}
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-rose-300 sm:text-xs">
                    Priorytetowe błędy i wycieki R
                  </h3>
                  <span className="text-[11px] text-slate-500">{normalizedMistakes.length} pozycji</span>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  {normalizedMistakes.map((m, i) => (
                    <div
                      key={`${m.title}-${i}`}
                      className="rounded-xl border border-rose-500/25 bg-slate-950/70 p-3.5 sm:p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-bold text-white sm:text-sm">{i + 1}. {m.title}</div>
                        <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${severityBadgeClass(m.severity)}`}>
                          {m.severity}
                        </span>
                      </div>
                      {m.evidence && (
                        <p className="mt-2 text-xs leading-relaxed text-slate-400">
                          <strong className="text-slate-200">Dowód:</strong> {m.evidence}
                        </p>
                      )}
                      {m.fix && (
                        <p className="mt-2 rounded-lg border border-slate-800 bg-[#0d1320] px-3 py-2 text-xs text-emerald-200">
                          <strong className="text-emerald-400">Korekta:</strong> {m.fix}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-amber-300 sm:text-xs">
                  Setup Playbook
                </h3>
                <div className="grid gap-3 md:grid-cols-3">
                  {normalizedPlaybook.map((s, i) => (
                    <div
                      key={`${s.setup}-${i}`}
                      className="flex flex-col justify-between rounded-xl border border-amber-500/25 bg-slate-950/70 p-3.5 sm:p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs font-bold text-white">
                            {s.setup}
                          </span>
                          <span className="text-xs font-semibold text-cyan-300">{s.action}</span>
                        </div>
                        <p className="mt-2.5 text-xs leading-relaxed text-slate-200 sm:mt-3">{s.rationale}</p>
                      </div>
                      <div className="mt-3 border-t border-slate-800 pt-2 text-[11px] text-slate-400">
                        <strong className="text-slate-200">Invalidacja:</strong> {s.invalidation}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-300 sm:text-xs">
                  Reguły na kolejną sesję NY
                </h3>
                <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                  {(aiResult.nextSessionRules || []).map((rule, i) => (
                    <li
                      key={`${i}-${rule.slice(0, 12)}`}
                      className="flex items-start gap-2.5 rounded-xl border border-slate-800/80 bg-[#0d1320] px-3 py-2.5 text-xs text-slate-200 sm:px-3.5"
                    >
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-emerald-500/20 text-[11px] font-bold text-emerald-300">
                        {i + 1}
                      </span>
                      <span className="leading-relaxed">{rule}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
