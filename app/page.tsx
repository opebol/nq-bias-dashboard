"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import JournalSection, {
  JournalState,
  JournalTab,
  TradeEntry,
} from "./components/JournalSection";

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

const DAILY_CAP_R = 5;
const MIN_DATE_KEY = "2026-01-01";
const MIN_YEAR = 2026;
const HIGH_IMPACT_REGEX =
  /\b(CPI|PPI|NFP|FOMC|POWELL|FED|PCE|PAYROLLS|RATE|INFLATION)\b/i;

const MONTH_NAMES = [
  "Styczeń", "Luty", "Marzec", "Kwiecień", "Maj", "Czerwiec",
  "Lipiec", "Sierpień", "Wrzesień", "Październik", "Listopad", "Grudzień",
];

const MONTH_SHORT = [
  "Sty", "Lut", "Mar", "Kwi", "Maj", "Cze",
  "Lip", "Sie", "Wrz", "Paź", "Lis", "Gru",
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

function normalizeMonthEn(month: string): string {
  const idx = MONTHS_EN.findIndex(
    (m) => m.toLowerCase() === String(month || "").trim().toLowerCase()
  );
  return idx >= 0 ? MONTHS_EN[idx] : "January";
}

function normalizeNoTradeMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const match = key.match(/^(\d{4})[-_\s]([A-Za-z]+)$/);
    const normKey = match
      ? `${Number(match[1])}-${normalizeMonthEn(match[2])}`
      : key.trim();
    if (!normKey || !Array.isArray(value)) continue;
    const days = Array.from(
      new Set(
        value
          .map((d) => parseDayNum(String(d)))
          .filter((n) => n >= 1 && n <= 31)
          .map(String)
      )
    ).sort((a, b) => Number(a) - Number(b));
    if (days.length > 0) {
      out[normKey] = days;
    }
  }
  return out;
}

function isMonthRevealedForNoTrade(
  year: number,
  monthIdx: number,
  todayKey: string
): boolean {
  const [curYear, curMonth1Based] = todayKey.split("-").map(Number);
  if (year < curYear) return true;
  if (year === curYear) return monthIdx + 1 <= curMonth1Based;
  return false;
}

function isDateMarkedNoTrade(
  dateKey: string,
  noTradeMap: Record<string, string[]>,
  todayKey: string
): boolean {
  const [yStr, mStr, dStr] = dateKey.split("-");
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const dayNum = Number(dStr);
  if (!year || monthIdx < 0 || monthIdx > 11 || !dayNum) return false;
  if (!isMonthRevealedForNoTrade(year, monthIdx, todayKey)) return false;
  const key = `${year}-${MONTHS_EN[monthIdx]}`;
  return (noTradeMap[key] || []).includes(String(dayNum));
}

const NAV_TABS: { id: MainTab; label: string }[] = [
  { id: "session", label: "Sesja" },
  { id: "dashboard", label: "Dashboard" },
  { id: "trades", label: "Trades" },
  { id: "payouts", label: "Payouts" },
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
  const [noTradeDays, setNoTradeDays] = useState<Record<string, string[]>>({});
  const [payoutsCount2027, setPayoutsCount2027] = useState<number>(0);

  const initialParts = todayKey.split("-").map(Number);
  const currentMonthYear = Math.max(MIN_YEAR, initialParts[0] || 2026);
  const currentMonthIndex = (initialParts[1] || 1) - 1;

  const [viewYear, setViewYear] = useState<number>(currentMonthYear);
  const [viewMonth, setViewMonth] = useState<number>(currentMonthIndex);

  const isViewingCurrentMonth =
    viewYear === currentMonthYear && viewMonth === currentMonthIndex;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const syncFromJournalState = useCallback((json: Partial<JournalState> | null | undefined) => {
    if (!json) return;
    if (Array.isArray(json.trades)) {
      setTrades(json.trades);
    }
    setNoTradeDays(normalizeNoTradeMap(json.noTradeDays));
    if (Array.isArray(json.payouts)) {
      setPayoutsCount2027(
        json.payouts.filter((p) => p.date?.startsWith("2027-")).length
      );
    }
  }, []);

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

  const loadTradesForCalendar = useCallback(async () => {
    try {
      const res = await fetch("/api/journal", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as JournalState;
      syncFromJournalState(json);
    } catch {
      // Ignoruj brak journala
    }
  }, [syncFromJournalState]);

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

  useEffect(() => {
    if (tab === "session") {
      loadTradesForCalendar();
    }
  }, [tab, loadTradesForCalendar]);

  const highImpactNews = useMemo(() => {
    return (data?.majorNews || []).filter((n) => HIGH_IMPACT_REGEX.test(n));
  }, [data]);

  const isSelectedDateNoTrade = useMemo(() => {
    const targetKey = data?.dateKey || selectedDate;
    return isDateMarkedNoTrade(targetKey, noTradeDays, todayKey);
  }, [data?.dateKey, selectedDate, noTradeDays, todayKey]);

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

    const out = new Map<
      string,
      { rr: number; wr: number | null; count: number; wins: number; losses: number }
    >();
    for (const [key, list] of grouped.entries()) {
      let runningR = 0;
      let wins = 0;
      let losses = 0;
      let counted = 0;

      for (const t of list) {
        const rawRr = Number(t.rr) || 0;
        let effectiveRr = rawRr;

        if (calendarTrueMode && rawRr > 0) {
          const remaining = Math.max(0, DAILY_CAP_R - runningR);
          if (remaining <= 0) {
            continue;
          }
          effectiveRr = Math.min(rawRr, remaining);
        }

        runningR += effectiveRr;
        counted++;
        if (t.outcome === "WIN") wins++;
        if (t.outcome === "LOSS") losses++;
      }

      const wr = wins + losses > 0 ? (wins / (wins + losses)) * 100 : null;
      out.set(key, { rr: runningR, wr, count: counted, wins, losses });
    }
    return out;
  }, [trades, calendarTrueMode]);

  const calendarWeeks = useMemo(() => {
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    type Cell = {
      key: string | null;
      day: number | null;
      monthLabel: string;
      rr: number;
      wr: number | null;
      count: number;
      wins: number;
      losses: number;
      isNoTrade: boolean;
      isOutsideMonth: boolean;
    };
    const weeks: { days: Cell[]; weekRr: number; weekWins: number; weekLosses: number }[] = [];

    const buildCell = (d: number, outside: boolean): Cell => {
      const dt = new Date(Date.UTC(viewYear, viewMonth, d));
      const y = dt.getUTCFullYear();
      const m = dt.getUTCMonth();
      const dayNum = dt.getUTCDate();
      const key = `${y}-${pad2(m + 1)}-${pad2(dayNum)}`;
      const metric = dayMetricsMap.get(key) || {
        rr: 0, wr: null, count: 0, wins: 0, losses: 0,
      };
      const isNoTrade =
        metric.count === 0 &&
        isMonthRevealedForNoTrade(y, m, todayKey) &&
        (noTradeDays[`${y}-${MONTHS_EN[m]}`] || []).includes(String(dayNum));

      return {
        key,
        day: dayNum,
        monthLabel: MONTH_SHORT[m],
        ...metric,
        isNoTrade,
        isOutsideMonth: outside,
      };
    };

    let currentWeek: Cell[] = [];
    let firstWeekdayAdded = false;

    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(Date.UTC(viewYear, viewMonth, d));
      const dow = dt.getUTCDay();
      if (dow === 0 || dow === 6) continue;

      if (!firstWeekdayAdded) {
        const leadingDays: Cell[] = [];
        let backOffset = 1;
        while (leadingDays.length < dow - 1) {
          const prevDt = new Date(Date.UTC(viewYear, viewMonth, 1 - backOffset));
          backOffset++;
          const prevDow = prevDt.getUTCDay();
          if (prevDow === 0 || prevDow === 6) continue;
          leadingDays.unshift(buildCell(1 - (backOffset - 1), true));
        }
        currentWeek.push(...leadingDays);
        firstWeekdayAdded = true;
      }

      currentWeek.push(buildCell(d, false));

      if (currentWeek.length === 5) {
        const weekRr = currentWeek.reduce((s, c) => s + (c.count > 0 ? c.rr : 0), 0);
        const weekWins = currentWeek.reduce((s, c) => s + c.wins, 0);
        const weekLosses = currentWeek.reduce((s, c) => s + c.losses, 0);
        weeks.push({ days: currentWeek, weekRr, weekWins, weekLosses });
        currentWeek = [];
      }
    }

    if (currentWeek.length > 0) {
      let forwardOffset = 1;
      while (currentWeek.length < 5) {
        const nextDt = new Date(Date.UTC(viewYear, viewMonth, daysInMonth + forwardOffset));
        const nextDow = nextDt.getUTCDay();
        if (nextDow !== 0 && nextDow !== 6) {
          currentWeek.push(buildCell(daysInMonth + forwardOffset, true));
        }
        forwardOffset++;
      }
      const weekRr = currentWeek.reduce((s, c) => s + (c.count > 0 ? c.rr : 0), 0);
      const weekWins = currentWeek.reduce((s, c) => s + c.wins, 0);
      const weekLosses = currentWeek.reduce((s, c) => s + c.losses, 0);
      weeks.push({ days: currentWeek, weekRr, weekWins, weekLosses });
    }

    return weeks;
  }, [viewYear, viewMonth, dayMetricsMap, noTradeDays, todayKey]);

  const monthSummary = useMemo(() => {
    const prefix = `${viewYear}-${pad2(viewMonth + 1)}-`;
    let rr = 0;
    let wins = 0;
    let losses = 0;
    for (const [key, m] of dayMetricsMap.entries()) {
      if (!key.startsWith(prefix)) continue;
      rr += m.rr;
      wins += m.wins;
      losses += m.losses;
    }
    const wr = wins + losses > 0 ? (wins / (wins + losses)) * 100 : null;
    return { rr, wr };
  }, [viewYear, viewMonth, dayMetricsMap]);

  const verdictStyle =
    data?.shouldTrade === "YES"
      ? {
          card: "border-emerald-500/30 bg-emerald-500/[0.08]",
          badge: "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30",
          label: "TAK — TRADUJ",
        }
      : data?.shouldTrade === "NO"
      ? {
          card: "border-rose-500/35 bg-rose-500/[0.08]",
          badge: "bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/30",
          label: "NIE — ODPUSZCZAMY",
        }
      : {
          card: "border-amber-500/35 bg-amber-500/[0.08]",
          badge: "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/30",
          label: "OSTROŻNIE",
        };

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#070b12] text-slate-100">
      <main className="mx-auto w-full max-w-6xl px-3 py-4 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-7">
        <header className="mb-4 flex w-full flex-col gap-3 rounded-2xl border border-white/10 bg-[#0e1420]/90 p-3.5 shadow-xl shadow-black/20 backdrop-blur-md sm:mb-6 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500/25 to-cyan-500/20 ring-1 ring-emerald-400/30">
                <span className="text-xs font-black tracking-tight text-emerald-300">
                  MNQ
                </span>
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-base font-bold tracking-tight text-white">
                  MNQ Dashboard
                </h1>
                <p className="truncate text-[11px] text-slate-400">
                  Sesja • Trades • Payouts 2027 • AI
                </p>
              </div>
            </div>
          </div>

          <nav className="grid w-full grid-cols-3 gap-1.5 rounded-xl bg-[#070b12]/90 p-1 ring-1 ring-white/5 sm:flex sm:w-auto sm:items-center">
            {NAV_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-lg px-2 py-2 text-center text-[11px] font-semibold transition sm:px-3.5 sm:text-xs ${
                  tab === t.id
                    ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                    : "text-slate-400 hover:bg-white/5 hover:text-white"
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </header>

        {tab === "session" && (
          <div className="mx-auto w-full max-w-4xl space-y-3.5 sm:space-y-4">
            <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="grid grid-cols-[44px_1fr_44px] items-center rounded-xl border border-white/10 bg-[#0e1420] sm:flex">
                <button
                  type="button"
                  onClick={() => stepDay(-1)}
                  disabled={loading || selectedDate <= MIN_DATE_KEY}
                  className="py-2.5 text-center text-sm text-slate-200 hover:bg-white/5 disabled:opacity-35 sm:px-3.5"
                >
                  ←
                </button>
                <span className="border-x border-white/10 py-2.5 text-center text-xs font-semibold tracking-wide text-slate-100 sm:px-4">
                  {selectedDate}
                </span>
                <button
                  type="button"
                  onClick={() => stepDay(1)}
                  disabled={loading || selectedDate >= todayKey}
                  className="py-2.5 text-center text-sm text-slate-200 hover:bg-white/5 disabled:opacity-35 sm:px-3.5"
                >
                  →
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                <button
                  type="button"
                  onClick={() => loadSession(selectedDate, true)}
                  disabled={loading}
                  className="rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-40"
                >
                  Odśwież
                </button>
                {selectedDate !== todayKey ? (
                  <button
                    type="button"
                    onClick={goToToday}
                    disabled={loading}
                    className="rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
                  >
                    Dzisiaj
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCalendarOpen((v) => !v)}
                    className="rounded-xl border border-white/15 bg-[#0e1420] px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-white/5"
                  >
                    {calendarOpen ? "Ukryj kalendarz" : "Kalendarz"}
                  </button>
                )}
                {selectedDate !== todayKey && (
                  <button
                    type="button"
                    onClick={() => setCalendarOpen((v) => !v)}
                    className="col-span-2 rounded-xl border border-white/15 bg-[#0e1420] px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-white/5 sm:col-span-1"
                  >
                    {calendarOpen ? "Ukryj kalendarz" : "Kalendarz"}
                  </button>
                )}
              </div>
            </div>

            {calendarOpen && (
              <section className="w-full rounded-2xl border border-white/10 bg-[#0e1420]/95 p-2.5 sm:p-4">
                <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center justify-between gap-2 sm:justify-start">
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
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm text-white hover:bg-white/10"
                    >
                      ←
                    </button>
                    <div className="text-center sm:text-left">
                      <div className="text-xs font-bold text-white sm:text-sm">
                        {MONTH_NAMES[viewMonth]} {viewYear}
                      </div>
                      <div className="text-[10px] text-slate-400 sm:text-[11px]">
                        Miesiąc:{" "}
                        <span
                          className={
                            monthSummary.rr >= 0
                              ? "font-bold text-emerald-400"
                              : "font-bold text-rose-400"
                          }
                        >
                          {monthSummary.rr >= 0 ? "+" : ""}
                          {monthSummary.rr.toFixed(1)}R
                        </span>
                        {monthSummary.wr !== null &&
                          ` • WR ${monthSummary.wr.toFixed(0)}%`}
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
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm text-white hover:bg-white/10"
                    >
                      →
                    </button>
                    {!isViewingCurrentMonth && (
                      <button
                        type="button"
                        onClick={() => {
                          setViewYear(currentMonthYear);
                          setViewMonth(currentMonthIndex);
                        }}
                        className="rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                      >
                        Ten mies.
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 rounded-xl bg-[#070b12] p-0.5 text-[11px] ring-1 ring-white/5">
                    <button
                      type="button"
                      onClick={() => setCalendarTrueMode(false)}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold ${
                        !calendarTrueMode
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-slate-400"
                      }`}
                    >
                      Zwykły
                    </button>
                    <button
                      type="button"
                      onClick={() => setCalendarTrueMode(true)}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold ${
                        calendarTrueMode
                          ? "bg-amber-500/20 text-amber-300"
                          : "text-slate-400"
                      }`}
                    >
                      True (+5R)
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-6 gap-1 text-center text-[10px] font-semibold uppercase text-slate-400 sm:gap-1.5 sm:text-[11px]">
                  {WEEKDAYS.map((w) => (
                    <div key={w} className="py-1">
                      {w}
                    </div>
                  ))}
                  <div className="py-1 text-emerald-300/90">Tydz.</div>
                </div>

                <div className="mt-1 space-y-1 sm:space-y-1.5">
                  {calendarWeeks.map((wk, wIdx) => (
                    <div key={wIdx} className="grid grid-cols-6 gap-1 sm:gap-1.5">
                      {wk.days.map((cell, idx) => {
                        if (!cell.key || !cell.day) {
                          return (
                            <div
                              key={"empty-" + idx}
                              className="h-12 rounded-lg border border-transparent sm:h-14"
                            />
                          );
                        }
                        const isOut =
                          cell.key > todayKey || cell.key < MIN_DATE_KEY;
                        const isSel = cell.key === selectedDate;
                        const bgClass =
                          cell.count > 0
                            ? cell.rr > 0
                              ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-100"
                              : cell.rr < 0
                              ? "border-rose-500/35 bg-rose-500/15 text-rose-100"
                              : "border-white/15 bg-white/5 text-slate-200"
                            : cell.isNoTrade
                            ? "border-amber-400/70 bg-amber-400/15 text-amber-100"
                            : cell.isOutsideMonth
                            ? "border-white/10 bg-[#070b12]/90 text-slate-300"
                            : "border-white/5 bg-[#070b12]/70 text-slate-200";

                        return (
                          <button
                            type="button"
                            key={`${cell.key}-${idx}`}
                            disabled={isOut}
                            onClick={() => {
                              setCalendarOpen(false);
                              loadSession(cell.key!);
                            }}
                            className={
                              "flex h-12 min-w-0 flex-col items-center justify-center rounded-lg border px-0.5 text-center transition hover:border-white/30 sm:h-14 sm:px-1 " +
                              bgClass +
                              (isSel ? " ring-2 ring-emerald-400" : "") +
                              (cell.isOutsideMonth ? " border-dashed opacity-85" : "") +
                              (isOut ? " cursor-not-allowed opacity-35" : "")
                            }
                          >
                            <span className="text-[11px] font-bold sm:text-xs">
                              {cell.day}
                              {cell.isOutsideMonth && (
                                <span className="ml-0.5 text-[8px] font-normal text-slate-400">
                                  {cell.monthLabel}
                                </span>
                              )}
                            </span>
                            {cell.count > 0 ? (
                              <>
                                <span
                                  className={`text-[9px] font-semibold leading-tight sm:text-[10px] ${
                                    cell.rr >= 0
                                      ? "text-emerald-300"
                                      : "text-rose-300"
                                  }`}
                                >
                                  {cell.rr >= 0 ? "+" : ""}
                                  {cell.rr.toFixed(1)}R
                                </span>
                                <span className="hidden text-[9px] text-slate-300 sm:block">
                                  {cell.wr !== null
                                    ? `${cell.wr.toFixed(0)}% WR`
                                    : "BE"}
                                </span>
                              </>
                            ) : cell.isNoTrade ? (
                              <span className="text-[9px] font-semibold text-amber-300">
                                NO-TRADE
                              </span>
                            ) : (
                              <span className="text-[9px] text-slate-600">—</span>
                            )}
                          </button>
                        );
                      })}

                      <div
                        className={`flex h-12 min-w-0 flex-col items-center justify-center rounded-lg border px-0.5 text-center sm:h-14 sm:px-1 ${
                          wk.weekRr > 0
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : wk.weekRr < 0
                            ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                            : "border-white/5 bg-[#070b12] text-slate-400"
                        }`}
                      >
                        <span className="text-[8px] uppercase text-slate-400 sm:text-[9px]">
                          W{wIdx + 1}
                        </span>
                        <span className="text-[10px] font-bold leading-tight sm:text-xs">
                          {wk.weekRr >= 0 ? "+" : ""}
                          {wk.weekRr.toFixed(1)}R
                        </span>
                        <span className="hidden text-[9px] text-slate-400 sm:block">
                          {wk.weekWins + wk.weekLosses > 0
                            ? `${(
                                (wk.weekWins / (wk.weekWins + wk.weekLosses)) *
                                100
                              ).toFixed(0)}%`
                            : "—"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {error && (
              <div className="break-words rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 text-sm text-rose-200">
                {error}
              </div>
            )}

            {loading && !data && (
              <div className="rounded-2xl border border-white/10 bg-[#0e1420]/90 p-8 text-center text-sm text-slate-400">
                Sprawdzam źródła, święta i newsy na {selectedDate}...
              </div>
            )}

            {data && (
              <div className="space-y-3.5 sm:space-y-4">
                {highImpactNews.length > 0 && (
                  <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-rose-300">
                      ⚠️ High Impact News (USD)
                    </div>
                    <ul className="mt-2 space-y-1.5 break-words text-sm font-medium text-rose-100">
                      {highImpactNews.map((item, i) => (
                        <li key={i}>• {item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <section
                  className={"rounded-2xl border p-4 sm:p-6 " + verdictStyle.card}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                      Czy dzisiaj tradować? ({data.dateKey})
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {isSelectedDateNoTrade && (
                        <span className="rounded-full bg-amber-400/20 px-3 py-1 text-[11px] font-bold tracking-wide text-amber-200 ring-1 ring-amber-400/45">
                          NO-TRADE (DZIENNIK)
                        </span>
                      )}
                      <span
                        className={
                          "rounded-full px-3 py-1 text-[11px] font-bold tracking-wide " +
                          verdictStyle.badge
                        }
                      >
                        {verdictStyle.label}
                      </span>
                    </div>
                  </div>

                  <h2 className="mt-3 break-words text-xl font-bold text-white sm:text-2xl">
                    {data.tradeVerdictTitle}
                  </h2>
                  <p className="mt-2 break-words text-sm leading-relaxed text-slate-200">
                    {data.tradeReason}
                  </p>
                </section>

                <section className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
                  <div className="rounded-2xl border border-white/10 bg-[#0e1420]/90 p-4">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Bank Holiday
                    </div>
                    <div
                      className={
                        "mt-1 text-base font-bold " +
                        (data.isBankHoliday ? "text-amber-300" : "text-emerald-400")
                      }
                    >
                      {data.isBankHoliday ? "TAK" : "NIE"}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/10 bg-[#0e1420]/90 p-4">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Zamknięcie sesji
                    </div>
                    <div className="mt-1 break-words text-sm font-bold text-white sm:text-base">
                      {data.sessionClosePL}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/10 bg-[#0e1420]/90 p-4">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Okno do uniknięcia
                    </div>
                    <div className="mt-1 break-words text-sm font-bold text-amber-200 sm:text-base">
                      {data.avoidWindowPL}
                    </div>
                  </div>
                </section>

                <section className="rounded-2xl border border-white/10 bg-[#0e1420]/90 p-4 sm:p-5">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                      Potwierdzone newsy i źródła
                    </h3>
                    <span className="break-words text-[11px] text-slate-500">
                      {data.searchSource ? `${data.searchSource} • ` : ""}
                      {new Date(data.updatedAt).toLocaleTimeString("pl-PL")}
                    </span>
                  </div>

                  {data.majorNews.length > 0 ? (
                    <ul className="mt-3 space-y-2 text-xs text-amber-100 sm:text-sm">
                      {data.majorNews.map((item, idx) => (
                        <li
                          key={idx}
                          className="break-words rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2.5"
                        >
                          {item}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 text-sm text-slate-400">
                      Brak wydarzeń High Impact USD w tym dniu.
                    </p>
                  )}
                </section>

                <div className="text-right text-[11px] text-slate-500">
                  Wypłaty 2027: {payoutsCount2027}
                </div>
              </div>
            )}
          </div>
        )}

        {tab !== "session" && (
          <JournalSection
            activeTab={tab}
            onJournalUpdated={syncFromJournalState}
          />
        )}
      </main>
    </div>
  );
}
