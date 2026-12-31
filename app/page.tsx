"use client";

import { useEffect, useMemo, useState } from "react";
import JournalSection, { JournalTab, TradeEntry } from "./components/JournalSection";

type SessionData = {
  dateKey: string;
  updatedAt: string;
  modelUsed?: string;
  searchSource?: string;
  verified?: boolean;
  shouldTrade: "YES" | "CAUTION" | "NO";
  tradeVerdictTitle: string;
  tradeReason: string;
  isBankHoliday: boolean;
  sessionClosePL: string;
  avoidWindowPL: string;
  majorNews: string[];
};

type MainTab = "session" | JournalTab;

const MIN_DATE_KEY = "2026-01-01";
const MIN_YEAR = 2026;
const HIGH_IMPACT_REGEX =
  /\b(CPI|PPI|NFP|FOMC|POWELL|FED|PCE|PAYROLLS|RATE|INFLATION)\b/i;

const MONTH_NAMES = [
  "Styczeń", "Luty", "Marzec", "Kwiecień", "Maj", "Czerwiec",
  "Lipiec", "Sierpień", "Wrzesień", "Październik", "Listopad", "Grudzień",
];

const MONTHS_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const WEEKDAYS = ["Pn", "Wt", "Śr", "Cz", "Pt"];

function getTodayPL() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Warsaw",
  });
}

function pad2(n: number) {
  return n < 10 ? "0" + n : String(n);
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(
    dt.getUTCDate()
  )}`;
}

function parseDayNum(day?: string): number {
  if (!day) return 0;
  const m = day.match(/\d+/);
  return m ? parseInt(m[0], 10) : 0;
}

const NAV_TABS: { id: MainTab; label: string }[] = [
  { id: "session", label: "Sesja" },
  { id: "dashboard", label: "Dashboard" },
  { id: "2026", label: "2026" },
  { id: "2027", label: "2027" },
  { id: "payouts", label: "Payouts & Settings" },
  { id: "ai", label: "AI Błędy" },
];

export default function HomePage() {
  const todayKey = getTodayPL();
  const [tab, setTab] = useState<MainTab>("session");
  const [data, setData] = useState<SessionData | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(todayKey);
  const [calendarOpen, setCalendarOpen] = useState<boolean>(false);
  const [calendarTrueMode, setCalendarTrueMode] = useState<boolean>(false);
  const [trades, setTrades] = useState<TradeEntry[]>([]);

  const initialParts = todayKey.split("-").map(Number);
  const [viewYear, setViewYear] = useState<number>(
    Math.max(MIN_YEAR, initialParts[0] || 2026)
  );
  const [viewMonth, setViewMonth] = useState<number>(
    (initialParts[1] || 12) - 1
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadSession(date: string, forceRefresh = false) {
    const clampedDate =
      date < MIN_DATE_KEY ? MIN_DATE_KEY : date > todayKey ? todayKey : date;
    setSelectedDate(clampedDate);
    setLoading(true);
    setError(null);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const qs =
        "/api/bias?date=" +
        encodeURIComponent(clampedDate) +
        (forceRefresh ? "&refresh=1" : "");
      const res = await fetch(qs, {
        cache: "no-store",
        signal: controller.signal,
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Nie udało się pobrać danych sesji.");
      }
      setData(json);
    } catch (err: any) {
      setError(
        err?.name === "AbortError"
          ? "Przekroczono limit czasu (15s) przy pobieraniu danych sesji."
          : err?.message || "Błąd połączenia z serwerem."
      );
    } finally {
      clearTimeout(timeoutId);
      setLoading(false);
    }
  }

  async function loadTradesForCalendar() {
    try {
      const res = await fetch("/api/journal", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json?.trades)) {
        setTrades(json.trades);
      }
    } catch {
      // Ignoruj brak journala
    }
  }

  function stepDay(delta: number) {
    let nextDate = shiftDateKey(selectedDate, delta);
    while (nextDate >= MIN_DATE_KEY && nextDate <= todayKey) {
      const [y, m, d] = nextDate.split("-").map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      if (dow !== 0 && dow !== 6) break;
      nextDate = shiftDateKey(nextDate, delta);
    }
    if (nextDate < MIN_DATE_KEY || nextDate > todayKey) return;
    const [y, m] = nextDate.split("-").map(Number);
    setViewYear(Math.max(MIN_YEAR, y || 2026));
    setViewMonth((m || 1) - 1);
    loadSession(nextDate);
  }

  function goToToday() {
    const t = getTodayPL();
    const [y, m] = t.split("-").map(Number);
    setViewYear(Math.max(MIN_YEAR, y || 2026));
    setViewMonth((m || 1) - 1);
    loadSession(t);
  }

  useEffect(() => {
    loadSession(todayKey);
    loadTradesForCalendar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const highImpactNews = useMemo(() => {
    return (data?.majorNews || []).filter((n) => HIGH_IMPACT_REGEX.test(n));
  }, [data]);

  const dayMetricsMap = useMemo(() => {
    const grouped = new Map<string, TradeEntry[]>();
    for (const t of trades) {
      const mIdx = MONTHS_EN.findIndex(
        (m) => m.toLowerCase() === (t.month || "").trim().toLowerCase()
      );
      const dayNum = parseDayNum(t.day);
      if (mIdx < 0 || !dayNum) continue;
      const key = `${t.year}-${pad2(mIdx + 1)}-${pad2(dayNum)}`;
      const arr = grouped.get(key) || [];
      arr.push(t);
      grouped.set(key, arr);
    }

    const out = new Map<string, { rr: number; wr: number | null; count: number }>();
    for (const [key, list] of grouped.entries()) {
      const rawRr = list.reduce((s, x) => s + (Number(x.rr) || 0), 0);
      const rr = calendarTrueMode && rawRr > 5 ? 5 : rawRr;
      const w = list.filter((x) => x.outcome === "WIN").length;
      const l = list.filter((x) => x.outcome === "LOSS").length;
      const wr = w + l > 0 ? (w / (w + l)) * 100 : null;
      out.set(key, { rr, wr, count: list.length });
    }
    return out;
  }, [trades, calendarTrueMode]);

  const calendarWeeks = useMemo(() => {
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    type Cell = { key: string | null; day: number | null; rr: number; wr: number | null; count: number };
    const weeks: { days: Cell[]; weekRr: number; weekWins: number; weekLosses: number }[] = [];

    let currentWeek: Cell[] = [];
    let firstWeekdayAdded = false;

    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(Date.UTC(viewYear, viewMonth, d));
      const dow = dt.getUTCDay();
      if (dow === 0 || dow === 6) continue;

      if (!firstWeekdayAdded) {
        for (let i = 0; i < dow - 1; i++) {
          currentWeek.push({ key: null, day: null, rr: 0, wr: null, count: 0 });
        }
        firstWeekdayAdded = true;
      }

      const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
      const m = dayMetricsMap.get(key) || { rr: 0, wr: null, count: 0 };
      currentWeek.push({ key, day: d, ...m });

      if (currentWeek.length === 5) {
        const weekRr = currentWeek.reduce((s, c) => s + (c.count > 0 ? c.rr : 0), 0);
        const weekTrades = trades.filter((t) => {
          const mIdx = MONTHS_EN.findIndex((mName) => mName.toLowerCase() === (t.month || "").toLowerCase());
          const dn = parseDayNum(t.day);
          if (Number(t.year) !== viewYear || mIdx !== viewMonth || !dn) return false;
          const k = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(dn)}`;
          return currentWeek.some((c) => c.key === k);
        });
        const weekWins = weekTrades.filter((t) => t.outcome === "WIN").length;
        const weekLosses = weekTrades.filter((t) => t.outcome === "LOSS").length;
        weeks.push({ days: currentWeek, weekRr, weekWins, weekLosses });
        currentWeek = [];
      }
    }

    if (currentWeek.length > 0) {
      while (currentWeek.length < 5) {
        currentWeek.push({ key: null, day: null, rr: 0, wr: null, count: 0 });
      }
      const weekRr = currentWeek.reduce((s, c) => s + (c.count > 0 ? c.rr : 0), 0);
      const weekTrades = trades.filter((t) => {
        const mIdx = MONTHS_EN.findIndex((mName) => mName.toLowerCase() === (t.month || "").toLowerCase());
        const dn = parseDayNum(t.day);
        if (Number(t.year) !== viewYear || mIdx !== viewMonth || !dn) return false;
        const k = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(dn)}`;
        return currentWeek.some((c) => c.key === k);
      });
      const weekWins = weekTrades.filter((t) => t.outcome === "WIN").length;
      const weekLosses = weekTrades.filter((t) => t.outcome === "LOSS").length;
      weeks.push({ days: currentWeek, weekRr, weekWins, weekLosses });
    }

    return weeks;
  }, [viewYear, viewMonth, dayMetricsMap, trades]);

  const monthSummary = useMemo(() => {
    const prefix = `${viewYear}-${pad2(viewMonth + 1)}-`;
    let rr = 0;
    let wins = 0;
    let losses = 0;
    for (const [key, m] of dayMetricsMap.entries()) {
      if (!key.startsWith(prefix)) continue;
      rr += m.rr;
    }
    for (const t of trades) {
      const mIdx = MONTHS_EN.findIndex((mName) => mName.toLowerCase() === (t.month || "").toLowerCase());
      if (Number(t.year) === viewYear && mIdx === viewMonth) {
        if (t.outcome === "WIN") wins++;
        if (t.outcome === "LOSS") losses++;
      }
    }
    const wr = wins + losses > 0 ? (wins / (wins + losses)) * 100 : null;
    return { rr, wr };
  }, [viewYear, viewMonth, dayMetricsMap, trades]);

  const verdictStyle =
    data?.shouldTrade === "YES"
      ? {
          card: "border-emerald-500/40 bg-emerald-500/10",
          badge: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
          label: "TAK — TRADUJ",
        }
      : data?.shouldTrade === "NO"
      ? {
          card: "border-rose-500/50 bg-rose-500/10",
          badge: "bg-rose-500/20 text-rose-200 border-rose-500/50",
          label: "NIE — ODPUSZCZAMY",
        }
      : {
          card: "border-amber-500/40 bg-amber-500/10",
          badge: "bg-amber-500/20 text-amber-200 border-amber-500/40",
          label: "OSTROŻNIE",
        };

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 sm:py-8">
      <header className="mb-6 flex flex-col justify-between gap-4 rounded-2xl border border-slate-800/80 bg-[#0d1320]/85 p-4 backdrop-blur sm:flex-row sm:items-center sm:px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 ring-1 ring-emerald-500/30">
            <span className="text-sm font-black tracking-tighter text-emerald-400">
              NQ
            </span>
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
              NQ Dashboard
            </h1>
            <p className="text-[11px] text-slate-400">
              MNQ Session Checker • Trading Journal • Payouts • AI Coach
            </p>
          </div>
        </div>

        <nav className="no-scrollbar -mx-1 flex min-w-0 items-center gap-1.5 overflow-x-auto rounded-2xl border border-emerald-500/15 bg-[#071312]/90 p-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {NAV_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`shrink-0 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                  : "text-slate-300/80 hover:bg-white/5 hover:text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      {tab === "session" && (
        <div className="mx-auto max-w-4xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center rounded-xl border border-slate-800 bg-[#0d1320]">
              <button
                type="button"
                onClick={() => stepDay(-1)}
                disabled={loading || selectedDate <= MIN_DATE_KEY}
                className="px-3 py-2 text-sm text-slate-100 hover:bg-slate-800 disabled:opacity-40"
              >
                ←
              </button>
              <span className="border-x border-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">
                {selectedDate}
              </span>
              <button
                type="button"
                onClick={() => stepDay(1)}
                disabled={loading || selectedDate >= todayKey}
                className="px-3 py-2 text-sm text-slate-100 hover:bg-slate-800 disabled:opacity-40"
              >
                →
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => loadSession(selectedDate, true)}
                disabled={loading}
                className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-40"
              >
                Odśwież
              </button>
              {selectedDate !== todayKey && (
                <button
                  type="button"
                  onClick={goToToday}
                  disabled={loading}
                  className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
                >
                  Dzisiaj
                </button>
              )}
              <button
                type="button"
                onClick={() => setCalendarOpen((v) => !v)}
                className="rounded-xl border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs font-medium text-slate-100 hover:border-slate-500"
              >
                {calendarOpen ? "Ukryj kalendarz" : "Kalendarz"}
              </button>
            </div>
          </div>

          {calendarOpen && (
            <section className="rounded-2xl border border-slate-800 bg-[#0d1320]/90 p-3 sm:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (viewMonth === 0) {
                        setViewMonth(11);
                        setViewYear((y) => Math.max(MIN_YEAR, y - 1));
                      } else {
                        setViewMonth((m) => m - 1);
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-sm text-white hover:bg-slate-700"
                  >
                    ←
                  </button>
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {MONTH_NAMES[viewMonth]} {viewYear}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Miesiąc:{" "}
                      <span className={monthSummary.rr >= 0 ? "font-bold text-emerald-400" : "font-bold text-rose-400"}>
                        {monthSummary.rr >= 0 ? "+" : ""}
                        {monthSummary.rr.toFixed(1)}R
                      </span>
                      {monthSummary.wr !== null && ` • WR ${monthSummary.wr.toFixed(0)}%`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (viewMonth === 11) {
                        setViewMonth(0);
                        setViewYear((y) => y + 1);
                      } else {
                        setViewMonth((m) => m + 1);
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-sm text-white hover:bg-slate-700"
                  >
                    →
                  </button>
                </div>

                <div className="inline-flex rounded-xl border border-emerald-500/15 bg-[#040c0c] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setCalendarTrueMode(false)}
                    className={`rounded-lg px-2.5 py-1 font-semibold ${
                      !calendarTrueMode ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400"
                    }`}
                  >
                    Zwykły
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalendarTrueMode(true)}
                    className={`rounded-lg px-2.5 py-1 font-semibold ${
                      calendarTrueMode ? "bg-amber-500/20 text-amber-300" : "text-slate-400"
                    }`}
                  >
                    True (+5R)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-6 gap-1.5 text-center text-[11px] font-semibold uppercase text-slate-400">
                {WEEKDAYS.map((w) => (
                  <div key={w} className="py-1">
                    {w}
                  </div>
                ))}
                <div className="py-1 text-emerald-300/90">Tydzień</div>
              </div>

              <div className="mt-1 space-y-1.5">
                {calendarWeeks.map((wk, wIdx) => (
                  <div key={wIdx} className="grid grid-cols-6 gap-1.5">
                    {wk.days.map((cell, idx) => {
                      if (!cell.key || !cell.day) {
                        return <div key={"empty-" + idx} className="h-14 rounded-lg border border-transparent" />;
                      }
                      const isOut = cell.key > todayKey || cell.key < MIN_DATE_KEY;
                      const isSel = cell.key === selectedDate;
                      const bgClass =
                        cell.count === 0
                          ? "border-slate-800 bg-slate-950/60 text-slate-200"
                          : cell.rr > 0
                          ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-100"
                          : cell.rr < 0
                          ? "border-rose-500/35 bg-rose-500/15 text-rose-100"
                          : "border-slate-700 bg-slate-900/70 text-slate-200";

                      return (
                        <button
                          type="button"
                          key={cell.key}
                          disabled={isOut}
                          onClick={() => {
                            setCalendarOpen(false);
                            loadSession(cell.key!);
                          }}
                          className={
                            "flex h-14 flex-col items-center justify-center rounded-lg border px-1 text-center transition hover:border-slate-400 " +
                            bgClass +
                            (isSel ? " ring-2 ring-emerald-400" : "") +
                            (isOut ? " cursor-not-allowed opacity-30" : "")
                          }
                        >
                          <span className="text-xs font-bold">{cell.day}</span>
                          {cell.count > 0 ? (
                            <>
                              <span className={`text-[10px] font-semibold ${cell.rr >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
                                {cell.rr >= 0 ? "+" : ""}
                                {cell.rr.toFixed(1)}R
                              </span>
                              <span className="text-[9px] text-slate-300">
                                {cell.wr !== null ? `${cell.wr.toFixed(0)}% WR` : "BE"}
                              </span>
                            </>
                          ) : (
                            <span className="text-[9px] text-slate-500">—</span>
                          )}
                        </button>
                      );
                    })}

                    <div
                      className={`flex h-14 flex-col items-center justify-center rounded-lg border px-1 text-center ${
                        wk.weekRr > 0
                          ? "border-emerald-500/30 bg-emerald-950/50 text-emerald-300"
                          : wk.weekRr < 0
                          ? "border-rose-500/30 bg-rose-950/50 text-rose-300"
                          : "border-slate-800 bg-[#071312] text-slate-400"
                      }`}
                    >
                      <span className="text-[9px] uppercase text-slate-400">W{wIdx + 1}</span>
                      <span className="text-xs font-bold">
                        {wk.weekRr >= 0 ? "+" : ""}
                        {wk.weekRr.toFixed(1)}R
                      </span>
                      <span className="text-[9px] text-slate-400">
                        {wk.weekWins + wk.weekLosses > 0
                          ? `${((wk.weekWins / (wk.weekWins + wk.weekLosses)) * 100).toFixed(0)}%`
                          : "—"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
              {error}
            </div>
          )}

          {loading && !data && (
            <div className="rounded-2xl border border-slate-800 bg-[#0d1320]/80 p-8 text-center text-sm text-slate-400">
              Sprawdzam źródła, święta i newsy na {selectedDate}...
            </div>
          )}

          {data && (
            <div className="space-y-4">
              {highImpactNews.length > 0 && (
                <div className="rounded-2xl border border-rose-500/50 bg-rose-500/15 p-4">
                  <div className="text-xs font-bold uppercase tracking-wider text-rose-300">
                    ⚠️ High Impact News
                  </div>
                  <ul className="mt-1.5 space-y-1 text-sm font-medium text-rose-100">
                    {highImpactNews.map((item, i) => (
                      <li key={i}>• {item}</li>
                    ))}
                  </ul>
                </div>
              )}

              <section className={"rounded-2xl border p-5 sm:p-6 " + verdictStyle.card}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Czy dzisiaj tradować? ({data.dateKey})
                  </span>
                  <span
                    className={
                      "rounded-full border px-3 py-1 text-xs font-bold tracking-wide " +
                      verdictStyle.badge
                    }
                  >
                    {verdictStyle.label}
                  </span>
                </div>

                <h2 className="mt-3 text-xl font-bold text-white sm:text-2xl">
                  {data.tradeVerdictTitle}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-200">
                  {data.tradeReason}
                </p>
              </section>

              <section className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-800 bg-[#0d1320]/90 p-4">
                  <div className="text-xs uppercase tracking-wider text-slate-400">
                    Bank Holiday
                  </div>
                  <div
                    className={
                      "mt-1.5 text-base font-bold " +
                      (data.isBankHoliday ? "text-amber-300" : "text-emerald-400")
                    }
                  >
                    {data.isBankHoliday ? "TAK (wg źródeł)" : "NIE (wg źródeł)"}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0d1320]/90 p-4">
                  <div className="text-xs uppercase tracking-wider text-slate-400">
                    Zamknięcie sesji
                  </div>
                  <div className="mt-1.5 text-base font-bold text-white">
                    {data.sessionClosePL}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0d1320]/90 p-4">
                  <div className="text-xs uppercase tracking-wider text-slate-400">
                    Okno do uniknięcia
                  </div>
                  <div className="mt-1.5 text-base font-bold text-amber-200">
                    {data.avoidWindowPL}
                  </div>
                </div>
              </section>

              <section className="rounded-2xl border border-slate-800 bg-[#0d1320]/90 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Potwierdzone newsy i źródła
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    {data.searchSource ? `${data.searchSource} • ` : ""}
                    Zaktualizowano: {new Date(data.updatedAt).toLocaleTimeString("pl-PL")}
                  </span>
                </div>

                {data.majorNews.length > 0 ? (
                  <ul className="mt-3 space-y-2 text-sm text-amber-100">
                    {data.majorNews.map((item, idx) => (
                      <li
                        key={idx}
                        className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-sm text-slate-400">
                    Brak potwierdzonych wydarzeń makro w wynikach wyszukiwania dla tej daty.
                  </p>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {tab !== "session" && <JournalSection activeTab={tab} />}
    </main>
  );
}
