"use client";

import { useEffect, useMemo, useState } from "react";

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

type MistakeAnalysis = {
  summary: string;
  topMistakes: string[];
  setupActions: string[];
  nextSessionRules: string[];
};

export type JournalTab =
  | "dashboard"
  | "2026"
  | "2027"
  | "payouts"
  | "ai";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DEFAULT_SETUPS = [
  "bpr",
  "oob",
  "flipped rb",
  "10am",
  "ck zone",
  "vwap",
  "ko fib",
  "triple rej",
  "fib",
  "ndog/nwog ob",
  "bos",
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

function EquityChart({
  points,
}: {
  points: { label: string; value: number }[];
}) {
  if (points.length === 0) {
    return (
      <div className="flex h-56 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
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
  const stepX =
    series.length > 1 ? (width - padX * 2) / (series.length - 1) : 0;

  const coords = series.map((p, i) => {
    const x = padX + i * stepX;
    const y =
      height - padY - ((p.value - minVal) / span) * (height - padY * 2);
    return { x, y, ...p };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");

  const areaPath =
    `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(
      height - padY
    ).toFixed(1)} ` +
    `L ${coords[0].x.toFixed(1)} ${(height - padY).toFixed(1)} Z`;

  const last = series[series.length - 1].value;
  const strokeColor = last >= 0 ? "#10b981" : "#f43f5e";

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const val = minVal + t * span;
    const y = height - padY - t * (height - padY * 2);
    return { val, y };
  });

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-56 w-full min-w-[480px]"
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
              x1={padX}
              y1={t.y}
              x2={width - padX / 2}
              y2={t.y}
              stroke="#1e293b"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <text
              x={padX - 8}
              y={t.y + 4}
              textAnchor="end"
              fill="#64748b"
              fontSize="10"
            >
              {t.val.toFixed(1)}R
            </text>
          </g>
        ))}

        <path d={areaPath} fill="url(#eqGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {coords.length <= 45 &&
          coords.slice(1).map((c, idx) => (
            <circle
              key={idx}
              cx={c.x}
              cy={c.y}
              r="3"
              fill={
                c.value >= (coords[idx]?.value ?? 0) ? "#34d399" : "#fb7185"
              }
            />
          ))}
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

  const [dashYear, setDashYear] = useState<"ALL" | 2026 | 2027>("ALL");
  const [payoutYear, setPayoutYear] = useState<2026 | 2027>(2026);

  const [tMonth, setTMonth] = useState(
    MONTHS[new Date().getMonth()] || "December"
  );
  const [tDay, setTDay] = useState(String(new Date().getDate()));
  const [tSetup, setTSetup] = useState("bpr");
  const [tRr, setTRr] = useState("3");
  const [tOutcome, setTOutcome] = useState<TradeOutcome>("WIN");
  const [tNotes, setTNotes] = useState("");

  const [pAccountId, setPAccountId] = useState("");
  const [pDate, setPDate] = useState(
    new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" })
  );
  const [pGross, setPGross] = useState("");
  const [pSplit, setPSplit] = useState("90");
  const [pRate, setPRate] = useState("4.00");
  const [pTax, setPTax] = useState("19");
  const [pInvoice, setPInvoice] = useState("");

  const [atName, setAtName] = useState("");
  const [atSplit, setAtSplit] = useState("90");
  const [atFlag, setAtFlag] = useState("3");
  const [atCons, setAtCons] = useState("30");

  const [accId, setAccId] = useState("");
  const [accType, setAccType] = useState("50K Eval / PA");
  const [accCons, setAccCons] = useState("30");
  const [accProfit, setAccProfit] = useState("0");
  const [accMaxDaily, setAccMaxDaily] = useState("0");
  const [accPayouts, setAccPayouts] = useState("0");

  const [aiYear, setAiYear] = useState<"ALL" | 2026 | 2027>(2026);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<MistakeAnalysis | null>(null);
  const [aiMeta, setAiMeta] = useState<string | null>(null);

  async function loadJournal() {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/journal", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd ładowania danych.");
      setState(json);
      setPTax(String(json.defaultTaxRatePct ?? 19));
    } catch (e: any) {
      setErr(e?.message || "Nie udało się połączyć z API.");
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
    } catch (e: any) {
      setErr(e?.message || "Błąd zapisu.");
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    loadJournal();
  }, []);

  const trades = state?.trades || [];
  const filteredTrades = useMemo(() => {
    if (dashYear === "ALL") return trades;
    return trades.filter((t) => Number(t.year) === dashYear);
  }, [trades, dashYear]);

  const stats = useMemo(() => {
    const total = filteredTrades.length;
    const wins = filteredTrades.filter((t) => t.outcome === "WIN").length;
    const losses = filteredTrades.filter((t) => t.outcome === "LOSS").length;
    const be = filteredTrades.filter((t) => t.outcome === "BE").length;
    const totalR = filteredTrades.reduce(
      (sum, t) => sum + (Number(t.rr) || 0),
      0
    );
    const grossWinR = filteredTrades
      .filter((t) => t.rr > 0)
      .reduce((sum, t) => sum + t.rr, 0);
    const grossLossR = Math.abs(
      filteredTrades.filter((t) => t.rr < 0).reduce((sum, t) => sum + t.rr, 0)
    );
    const winRateNoLoss = total > 0 ? ((wins + be) / total) * 100 : 0;
    const pureWinRate = wins + losses > 0 ? (wins / (wins + losses)) * 100 : 0;
    const avgWinR = wins > 0 ? grossWinR / wins : 0;
    const profitFactor =
      grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? 99 : 0;

    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let curW = 0;
    let curL = 0;
    let runningR = 0;
    const eqPoints: { label: string; value: number }[] = [];

    for (const t of filteredTrades) {
      if (t.outcome === "WIN") {
        curW++;
        curL = 0;
      } else if (t.outcome === "LOSS") {
        curL++;
        curW = 0;
      } else {
        curW = 0;
        curL = 0;
      }
      if (curW > maxWinStreak) maxWinStreak = curW;
      if (curL > maxLossStreak) maxLossStreak = curL;
      runningR += Number(t.rr) || 0;
      eqPoints.push({
        label: `${t.month.slice(0, 3)} ${t.day || ""}`.trim(),
        value: Number(runningR.toFixed(2)),
      });
    }

    const setupMap = new Map<
      string,
      {
        setup: string;
        trades: number;
        wins: number;
        losses: number;
        be: number;
        r: number;
      }
    >();
    for (const t of filteredTrades) {
      const key = (t.setup || "other").trim().toLowerCase();
      const prev = setupMap.get(key) || {
        setup: key,
        trades: 0,
        wins: 0,
        losses: 0,
        be: 0,
        r: 0,
      };
      prev.trades += 1;
      if (t.outcome === "WIN") prev.wins += 1;
      else if (t.outcome === "LOSS") prev.losses += 1;
      else prev.be += 1;
      prev.r += Number(t.rr) || 0;
      setupMap.set(key, prev);
    }

    const setupRows = Array.from(setupMap.values()).sort((a, b) => b.r - a.r);

    const monthRows = MONTHS.map((m) => {
      const mt = filteredTrades.filter(
        (t) => t.month.toLowerCase() === m.toLowerCase()
      );
      const mw = mt.filter((t) => t.outcome === "WIN").length;
      const ml = mt.filter((t) => t.outcome === "LOSS").length;
      const mbe = mt.filter((t) => t.outcome === "BE").length;
      const mr = mt.reduce((s, t) => s + (Number(t.rr) || 0), 0);
      return {
        month: m,
        trades: mt.length,
        wins: mw,
        losses: ml,
        be: mbe,
        wr: mw + ml > 0 ? (mw / (mw + ml)) * 100 : 0,
        totalR: mr,
        avgR: mt.length > 0 ? mr / mt.length : 0,
      };
    });

    const activeMonths = monthRows.filter((m) => m.trades > 0).length || 1;

    return {
      total,
      wins,
      losses,
      be,
      totalR,
      winRateNoLoss,
      pureWinRate,
      avgWinR,
      profitFactor,
      avgTradesPerMonth: total / activeMonths,
      maxWinStreak,
      maxLossStreak,
      eqPoints,
      setupRows,
      monthRows,
    };
  }, [filteredTrades]);

  const payoutSummary = useMemo(() => {
    const list = state?.payouts || [];
    const byMonth = MONTHS.map((m, idx) => {
      const mm = String(idx + 1).padStart(2, "0");
      const items = list.filter((p) =>
        p.date?.startsWith(`${payoutYear}-${mm}`)
      );
      const grossUsd = items.reduce((s, p) => s + p.grossUsd, 0);
      const shareUsd = items.reduce(
        (s, p) => s + (p.grossUsd * p.profitSplitPct) / 100,
        0
      );
      const taxUsd = items.reduce(
        (s, p) =>
          s + ((p.grossUsd * p.profitSplitPct) / 100) * (p.taxRatePct / 100),
        0
      );
      const finalUsd = shareUsd - taxUsd;
      const sharePln = items.reduce(
        (s, p) => s + ((p.grossUsd * p.profitSplitPct) / 100) * p.usdPlnRate,
        0
      );
      const taxPln = items.reduce(
        (s, p) =>
          s +
          ((p.grossUsd * p.profitSplitPct) / 100) *
            p.usdPlnRate *
            (p.taxRatePct / 100),
        0
      );
      const finalPln = sharePln - taxPln;
      return {
        month: m,
        count: items.length,
        grossUsd,
        shareUsd,
        taxUsd,
        finalUsd,
        sharePln,
        taxPln,
        finalPln,
      };
    });

    const totals = byMonth.reduce(
      (acc, r) => ({
        count: acc.count + r.count,
        grossUsd: acc.grossUsd + r.grossUsd,
        shareUsd: acc.shareUsd + r.shareUsd,
        taxUsd: acc.taxUsd + r.taxUsd,
        finalUsd: acc.finalUsd + r.finalUsd,
        sharePln: acc.sharePln + r.sharePln,
        taxPln: acc.taxPln + r.taxPln,
        finalPln: acc.finalPln + r.finalPln,
      }),
      {
        count: 0,
        grossUsd: 0,
        shareUsd: 0,
        taxUsd: 0,
        finalUsd: 0,
        sharePln: 0,
        taxPln: 0,
        finalPln: 0,
      }
    );

    return { byMonth, totals };
  }, [state?.payouts, payoutYear]);

  function addTrade(year: 2026 | 2027) {
    if (!state) return;
    const rawRr = parseFloat(tRr.replace(",", "."));
    let finalRr = Number.isFinite(rawRr) ? rawRr : 0;
    if (tOutcome === "LOSS" && finalRr > 0) finalRr = -finalRr;
    if (tOutcome === "BE") finalRr = 0;

    const entry: TradeEntry = {
      id: uid(),
      year,
      month: tMonth,
      day: tDay.trim(),
      setup: tSetup.trim().toLowerCase() || "other",
      rr: finalRr,
      outcome: tOutcome,
      notes: tNotes.trim(),
    };
    saveState({ ...state, trades: [...state.trades, entry] }, "Trade dodany");
    setTNotes("");
  }

  function deleteTrade(id: string) {
    if (!state) return;
    saveState(
      { ...state, trades: state.trades.filter((t) => t.id !== id) },
      "Trade usunięty"
    );
  }

  function addPayout() {
    if (!state) return;
    const grossUsd = parseFloat(pGross.replace(",", ".")) || 0;
    if (grossUsd <= 0) return;
    const entry: PayoutEntry = {
      id: uid(),
      accountId: pAccountId.trim() || "MAIN",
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

  function addAccountType() {
    if (!state || !atName.trim()) return;
    const entry: AccountTypeSetting = {
      id: uid(),
      name: atName.trim(),
      profitSplitPct: parseFloat(atSplit) || 90,
      flagAfterPayouts: parseInt(atFlag, 10) || 3,
      consistencyLimitPct: parseFloat(atCons) || 30,
    };
    saveState(
      { ...state, accountTypes: [...state.accountTypes, entry] },
      "Typ konta dodany"
    );
    setAtName("");
  }

  function addAccount() {
    if (!state || !accId.trim()) return;
    const profit = parseFloat(accProfit) || 0;
    const maxDailyProfit = parseFloat(accMaxDaily) || 0;
    const consLimit = parseFloat(accCons) || 30;
    const ratio = profit > 0 ? (maxDailyProfit / profit) * 100 : 0;
    const alert =
      profit > 0 && ratio > consLimit
        ? `⚠️ ${ratio.toFixed(0)}% > ${consLimit}%`
        : "OK";
    const entry: AccountEntry = {
      id: accId.trim(),
      accountType: accType,
      consistencyLimitPct: consLimit,
      profit,
      maxDailyProfit,
      payouts: parseInt(accPayouts, 10) || 0,
      alert,
    };
    saveState({ ...state, accounts: [...state.accounts, entry] }, "Konto dodane");
    setAccId("");
  }

  async function runAiAnalysis() {
    setAiLoading(true);
    setErr(null);
    setAiResult(null);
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
      setAiMeta(
        `${json.modelUsed} • Przeanalizowano: ${json.analyzedCount} trade'ów`
      );
    } catch (e: any) {
      setErr(e?.message || "Błąd analizy AI.");
    } finally {
      setAiLoading(false);
    }
  }

  if (loading && !state) {
    return (
      <div className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/80 p-10 text-center text-sm text-slate-400">
        Ładowanie danych journala...
      </div>
    );
  }

  const allSetups = Array.from(
    new Set([...DEFAULT_SETUPS, ...trades.map((t) => t.setup.toLowerCase())])
  );

  return (
    <div className="space-y-5">
      {(msg || err) && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
            err
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {err || msg}
        </div>
      )}

      {activeTab === "dashboard" && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-white">Trading Dashboard</h2>
              <p className="text-xs text-slate-400">
                Overall Performance • Krzywa kapitału (R) • Setupy • Monthly
                Summary
              </p>
            </div>
            <div className="flex rounded-xl border border-slate-800 bg-[#0d1320] p-1 text-xs">
              {(["ALL", 2026, 2027] as const).map((y) => (
                <button
                  key={String(y)}
                  type="button"
                  onClick={() => setDashYear(y)}
                  className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                    dashYear === y
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {y === "ALL" ? "Wszystkie" : y}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              {
                label: "Total R",
                value: `${stats.totalR >= 0 ? "+" : ""}${fmt(stats.totalR, 1)} R`,
                accent: stats.totalR >= 0 ? "text-emerald-400" : "text-rose-400",
              },
              {
                label: "Win Rate (W/W+L)",
                value: `${fmt(stats.pureWinRate, 1)}%`,
                accent: "text-white",
              },
              {
                label: "Profit Factor",
                value: fmt(stats.profitFactor, 2),
                accent: "text-cyan-300",
              },
              {
                label: "Total Trades",
                value: `${stats.total} (${stats.wins}W / ${stats.losses}L / ${stats.be}BE)`,
                accent: "text-slate-100",
              },
              {
                label: "Avg Win (R)",
                value: `${fmt(stats.avgWinR, 2)} R`,
                accent: "text-emerald-300",
              },
              {
                label: "WR incl. BE",
                value: `${fmt(stats.winRateNoLoss, 1)}%`,
                accent: "text-slate-300",
              },
              {
                label: "Avg Trades / M",
                value: fmt(stats.avgTradesPerMonth, 1),
                accent: "text-slate-200",
              },
              {
                label: "Streaks (W / L)",
                value: `${stats.maxWinStreak} / ${stats.maxLossStreak}`,
                accent: "text-amber-300",
              },
            ].map((k) => (
              <div
                key={k.label}
                className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-4"
              >
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {k.label}
                </div>
                <div className={`mt-1.5 text-lg font-bold ${k.accent}`}>
                  {k.value}
                </div>
              </div>
            ))}
          </div>

          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Krzywa Kapitału (Skumulowane R)
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  stats.totalR >= 0
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-rose-500/15 text-rose-300"
                }`}
              >
                {stats.totalR >= 0 ? "+" : ""}
                {fmt(stats.totalR, 1)} R
              </span>
            </div>
            <EquityChart points={stats.eqPoints} />
          </section>

          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5 lg:col-span-2">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
                Setup Performance
              </h3>
              {stats.setupRows.length === 0 ? (
                <p className="text-xs text-slate-500">Brak zapisanych setupów.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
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
                        const wr =
                          row.wins + row.losses > 0
                            ? (row.wins / (row.wins + row.losses)) * 100
                            : 0;
                        return (
                          <tr key={row.setup} className="hover:bg-slate-800/30">
                            <td className="py-2.5 font-semibold uppercase text-slate-200">
                              {row.setup}
                            </td>
                            <td className="py-2.5 text-right text-slate-300">
                              {row.trades}
                            </td>
                            <td className="py-2.5 text-right text-slate-400">
                              {row.wins}/{row.losses}/{row.be}
                            </td>
                            <td className="py-2.5 text-right text-slate-200">
                              {fmt(wr, 1)}%
                            </td>
                            <td
                              className={`py-2.5 text-right font-bold ${
                                row.r >= 0 ? "text-emerald-400" : "text-rose-400"
                              }`}
                            >
                              {row.r >= 0 ? "+" : ""}
                              {fmt(row.r, 1)} R
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
                Prop Overview ({payoutYear})
              </h3>
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-[11px] uppercase text-slate-400">
                    Konta
                  </div>
                  <div className="mt-1 text-xl font-bold text-white">
                    {state?.accounts.length || 0}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-[11px] uppercase text-slate-400">
                    Final Payouts (USD)
                  </div>
                  <div className="mt-1 text-xl font-bold text-emerald-400">
                    ${fmt(payoutSummary.totals.finalUsd)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-[11px] uppercase text-slate-400">
                    Final Payouts (PLN)
                  </div>
                  <div className="mt-1 text-xl font-bold text-cyan-300">
                    {fmt(payoutSummary.totals.finalPln)} zł
                  </div>
                </div>
              </div>
            </section>
          </div>

          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
              Monthly Summary ({dashYear === "ALL" ? "Wszystkie lata" : dashYear})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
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
                    <tr
                      key={m.month}
                      className={
                        m.trades === 0
                          ? "text-slate-600"
                          : "text-slate-200 hover:bg-slate-800/30"
                      }
                    >
                      <td className="py-2 font-medium">{m.month}</td>
                      <td className="py-2 text-right">{m.trades}</td>
                      <td className="py-2 text-right text-emerald-400/90">
                        {m.wins}
                      </td>
                      <td className="py-2 text-right text-rose-400/90">
                        {m.losses}
                      </td>
                      <td className="py-2 text-right">{m.be}</td>
                      <td className="py-2 text-right">
                        {m.trades ? `${fmt(m.wr, 1)}%` : "-"}
                      </td>
                      <td
                        className={`py-2 text-right font-semibold ${
                          m.totalR > 0
                            ? "text-emerald-400"
                            : m.totalR < 0
                            ? "text-rose-400"
                            : ""
                        }`}
                      >
                        {m.trades
                          ? `${m.totalR >= 0 ? "+" : ""}${fmt(m.totalR, 1)} R`
                          : "-"}
                      </td>
                      <td className="py-2 text-right">
                        {m.trades ? fmt(m.avgR, 2) : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {(activeTab === "2026" || activeTab === "2027") &&
        (() => {
          const yearNum: 2026 | 2027 = activeTab === "2026" ? 2026 : 2027;
          const yearTrades = trades
            .filter((t) => Number(t.year) === yearNum)
            .slice()
            .reverse();

          return (
            <div className="space-y-5">
              <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
                <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">
                  Dodaj nowy trade ({yearNum})
                </h2>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
                  <select
                    value={tMonth}
                    onChange={(e) => setTMonth(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  >
                    {MONTHS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>

                  <input
                    value={tDay}
                    onChange={(e) => setTDay(e.target.value)}
                    placeholder="Dzień (np. 14)"
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />

                  <input
                    list="setup-options"
                    value={tSetup}
                    onChange={(e) => setTSetup(e.target.value)}
                    placeholder="Setup"
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />
                  <datalist id="setup-options">
                    {allSetups.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>

                  <input
                    value={tRr}
                    onChange={(e) => setTRr(e.target.value)}
                    placeholder="RR (np. 4.5)"
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                  />

                  <select
                    value={tOutcome}
                    onChange={(e) => setTOutcome(e.target.value as TradeOutcome)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-white"
                  >
                    <option value="WIN">WIN</option>
                    <option value="LOSS">LOSS</option>
                    <option value="BE">BE</option>
                  </select>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => addTrade(yearNum)}
                    className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    + Dodaj
                  </button>
                </div>
                <input
                  value={tNotes}
                  onChange={(e) => setTNotes(e.target.value)}
                  placeholder="Notatki (np. fvg, tdo, błąd: wejście za wcześnie bez potwierdzenia)"
                  className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                />
              </section>

              <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Historia {yearNum} ({yearTrades.length})
                  </h3>
                </div>
                {yearTrades.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    Brak trade&apos;ów w {yearNum}. Dodaj pierwszy powyżej.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                        <tr>
                          <th className="pb-2">Miesiąc</th>
                          <th className="pb-2">Dzień</th>
                          <th className="pb-2">Setup</th>
                          <th className="pb-2 text-right">RR</th>
                          <th className="pb-2 text-center">Wynik</th>
                          <th className="pb-2">Notatki</th>
                          <th className="pb-2 text-right">Akcja</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {yearTrades.map((t) => (
                          <tr key={t.id} className="hover:bg-slate-800/30">
                            <td className="py-2.5 text-slate-200">{t.month}</td>
                            <td className="py-2.5 text-slate-400">
                              {t.day || "-"}
                            </td>
                            <td className="py-2.5 font-semibold uppercase text-slate-200">
                              {t.setup}
                            </td>
                            <td
                              className={`py-2.5 text-right font-bold ${
                                t.rr > 0
                                  ? "text-emerald-400"
                                  : t.rr < 0
                                  ? "text-rose-400"
                                  : "text-slate-400"
                              }`}
                            >
                              {t.rr > 0 ? `+${t.rr}` : t.rr} R
                            </td>
                            <td className="py-2.5 text-center">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  t.outcome === "WIN"
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : t.outcome === "LOSS"
                                    ? "bg-rose-500/20 text-rose-300"
                                    : "bg-slate-700/60 text-slate-300"
                                }`}
                              >
                                {t.outcome}
                              </span>
                            </td>
                            <td className="max-w-xs truncate py-2.5 text-slate-400">
                              {t.notes || "—"}
                            </td>
                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => deleteTrade(t.id)}
                                className="text-rose-400/80 hover:text-rose-300"
                              >
                                Usuń
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          );
        })()}

      {activeTab === "payouts" && (
        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold uppercase tracking-wider text-white">
                Payouts Tracker
              </h2>
              <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                {([2026, 2027] as const).map((y) => (
                  <button
                    key={y}
                    type="button"
                    onClick={() => setPayoutYear(y)}
                    className={`rounded-md px-2.5 py-1 font-semibold ${
                      payoutYear === y
                        ? "bg-cyan-500/20 text-cyan-300"
                        : "text-slate-400"
                    }`}
                  >
                    {y}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
              <input
                value={pAccountId}
                onChange={(e) => setPAccountId(e.target.value)}
                placeholder="Account ID"
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                type="date"
                value={pDate}
                onChange={(e) => setPDate(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                value={pGross}
                onChange={(e) => setPGross(e.target.value)}
                placeholder="Gross (USD)"
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                value={pSplit}
                onChange={(e) => setPSplit(e.target.value)}
                placeholder="Split %"
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                value={pRate}
                onChange={(e) => setPRate(e.target.value)}
                placeholder="USD/PLN"
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <button
                type="button"
                disabled={saving}
                onClick={addPayout}
                className="rounded-xl bg-cyan-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
              >
                + Payout
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase text-slate-400">
                  Gross USD
                </div>
                <div className="mt-1 text-base font-bold text-white">
                  ${fmt(payoutSummary.totals.grossUsd)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase text-slate-400">
                  Your Share USD
                </div>
                <div className="mt-1 text-base font-bold text-emerald-300">
                  ${fmt(payoutSummary.totals.shareUsd)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase text-slate-400">
                  Final USD
                </div>
                <div className="mt-1 text-base font-bold text-emerald-400">
                  ${fmt(payoutSummary.totals.finalUsd)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-[10px] uppercase text-slate-400">
                  Final PLN
                </div>
                <div className="mt-1 text-base font-bold text-cyan-300">
                  {fmt(payoutSummary.totals.finalPln)} zł
                </div>
              </div>
            </div>
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
                Typy kont (Settings)
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={atName}
                  onChange={(e) => setAtName(e.target.value)}
                  placeholder="Nazwa (np. 150K PA)"
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={atSplit}
                  onChange={(e) => setAtSplit(e.target.value)}
                  placeholder="Split %"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={atCons}
                  onChange={(e) => setAtCons(e.target.value)}
                  placeholder="Consistency %"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={atFlag}
                  onChange={(e) => setAtFlag(e.target.value)}
                  placeholder="Flag after payouts"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <button
                  type="button"
                  onClick={addAccountType}
                  className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
                >
                  + Dodaj typ
                </button>
              </div>
              <ul className="mt-3 space-y-1.5 text-xs text-slate-300">
                {(state?.accountTypes || []).map((at) => (
                  <li
                    key={at.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2"
                  >
                    <span className="font-semibold text-white">{at.name}</span>
                    <span className="text-slate-400">
                      Split {at.profitSplitPct}% • Cons {at.consistencyLimitPct}%
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
                Aktywne konta
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={accId}
                  onChange={(e) => setAccId(e.target.value)}
                  placeholder="Account ID"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={accType}
                  onChange={(e) => setAccType(e.target.value)}
                  placeholder="Typ konta"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={accProfit}
                  onChange={(e) => setAccProfit(e.target.value)}
                  placeholder="Profit USD"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={accMaxDaily}
                  onChange={(e) => setAccMaxDaily(e.target.value)}
                  placeholder="Max Daily Profit"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={accPayouts}
                  onChange={(e) => setAccPayouts(e.target.value)}
                  placeholder="Payouts count"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                />
                <button
                  type="button"
                  onClick={addAccount}
                  className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
                >
                  + Dodaj konto
                </button>
              </div>
              <ul className="mt-3 space-y-1.5 text-xs">
                {(state?.accounts || []).map((a) => (
                  <li
                    key={a.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2"
                  >
                    <div>
                      <span className="font-semibold text-white">{a.id}</span>
                      <span className="ml-2 text-slate-400">
                        {a.accountType}
                      </span>
                    </div>
                    <span
                      className={
                        a.alert.includes("⚠️")
                          ? "font-bold text-amber-300"
                          : "text-emerald-400"
                      }
                    >
                      ${fmt(a.profit, 0)} • {a.alert}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}

      {activeTab === "ai" && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0d1320]/90 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-white">
                AI Analiza Błędów i Notatek
              </h2>
              <p className="text-xs text-slate-400">
                Wyciąga ukryte błędy z Twoich trade&apos;ów, setupów i notatek
                (w tym braków notatek przy stratach).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={String(aiYear)}
                onChange={(e) =>
                  setAiYear(
                    e.target.value === "ALL"
                      ? "ALL"
                      : (Number(e.target.value) as 2026 | 2027)
                  )
                }
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="2026">2026</option>
                <option value="2027">2027</option>
                <option value="ALL">Wszystkie</option>
              </select>
              <button
                type="button"
                disabled={aiLoading}
                onClick={runAiAnalysis}
                className="rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:opacity-90 disabled:opacity-50"
              >
                {aiLoading ? "Analizuję..." : "Uruchom analizę AI"}
              </button>
            </div>
          </div>

          {aiMeta && (
            <div className="mt-3 text-[11px] text-slate-500">{aiMeta}</div>
          )}

          {aiResult && (
            <div className="mt-5 space-y-4">
              <div className="rounded-xl border border-slate-700/80 bg-slate-950/60 p-4 text-sm text-slate-200">
                {aiResult.summary}
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-rose-300">
                    Główne błędy
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs text-rose-100">
                    {aiResult.topMistakes.map((item, i) => (
                      <li key={i}>• {item}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                    Setupy do korekty
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs text-amber-100">
                    {aiResult.setupActions.map((item, i) => (
                      <li key={i}>• {item}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                    Zasady na kolejną sesję
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs text-emerald-100">
                    {aiResult.nextSessionRules.map((item, i) => (
                      <li key={i}>• {item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
