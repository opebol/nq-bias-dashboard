"use client";

import { useEffect, useMemo, useState } from "react";

type MarketItem = {
  symbol: string;
  price: number | null;
  changePercent: number | null;
};

type MarketEvents = {
  isBankHoliday: boolean;
  sessionClosePL: string;
  majorNews: string[];
  tradingNote: string;
};

type TrendData = {
  regime:
    | "STRONG UPTREND"
    | "UPTREND"
    | "RANGE / MIXED"
    | "DOWNTREND"
    | "STRONG DOWNTREND";
  currentPrice: number | null;
  ema20: number | null;
  sma50: number | null;
  sma200: number | null;
  aboveEma20: boolean | null;
  aboveSma50: boolean | null;
  aboveSma200: boolean | null;
  rsi14: number | null;
  change5d: number | null;
  change20d: number | null;
  pdh: number | null;
  pdl: number | null;
  pdc: number | null;
  vsPrevDay: "ABOVE_PDH" | "BELOW_PDL" | "INSIDE_RANGE" | "UNKNOWN";
  esChange5d: number | null;
  nqVsEs5d: number | null;
};

type SessionOutcome = {
  actualDirection: "UP" | "DOWN" | "FLAT";
  changePercent: number;
  isHit: boolean | null;
  open0930?: number | null;
  close1600?: number | null;
};

type CalendarSummary = {
  direction: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE";
  bullishPercent: number;
  bearishPercent: number;
  confidencePercent: number;
  source?: string;
  outcome?: SessionOutcome | null;
};

type BiasData = {
  updatedAt: string;
  dateKey?: string;
  preNyTimePL?: string;
  modelUsed?: string;
  source?: string;
  lockedAfter1500?: boolean;
  direction: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE";
  bullishPercent: number;
  bearishPercent: number;
  confidencePercent: number;
  worldSummary: string;
  bullishDrivers: string[];
  bearishDrivers: string[];
  invalidation: string;
  marketEvents?: MarketEvents;
  trend?: TrendData | null;
  markets: MarketItem[];
  headlinesCount: number;
  outcome?: SessionOutcome | null;
  calendar?: Record<string, CalendarSummary>;
};

type NullableBias = BiasData | null;

const MIN_DATE_KEY = "2026-01-01";
const MIN_YEAR = 2026;

const HIGH_IMPACT_REGEX =
  /\b(CPI|PPI|NFP|FOMC|POWELL|FED|PCE|PAYROLLS|RATE|INFLATION)\b/i;

const SYMBOL_LABELS: Record<string, string> = {
  "NQ=F": "Nasdaq 100",
  "ES=F": "S&P 500",
  "^TNX": "Obligacje 10Y",
  "DX-Y.NYB": "Dolar (DXY)",
  "^VIX": "Strach (VIX)",
  SMH: "Półprzewodniki (SMH)",
  "CL=F": "Ropa (WTI)",
  NVDA: "Nvidia",
  AAPL: "Apple",
  MSFT: "Microsoft",
};

const MONTH_NAMES = [
  "Styczeń",
  "Luty",
  "Marzec",
  "Kwiecień",
  "Maj",
  "Czerwiec",
  "Lipiec",
  "Sierpień",
  "Wrzesień",
  "Październik",
  "Listopad",
  "Grudzień",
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

function fmtPct(v: number | null) {
  if (v === null || v === undefined) return "—";
  return (v > 0 ? "+" : "") + v + "%";
}

export default function HomePage() {
  const todayKey = getTodayPL();
  const [data, setData] = useState<NullableBias>(null);
  const [calendarMap, setCalendarMap] = useState<
    Record<string, CalendarSummary>
  >({});
  const [selectedDate, setSelectedDate] = useState<string>(todayKey);
  const [calendarOpen, setCalendarOpen] = useState<boolean>(false);

  const initialParts = todayKey.split("-").map(Number);
  const [viewYear, setViewYear] = useState<number>(
    Math.max(MIN_YEAR, initialParts[0] || 2026)
  );
  const [viewMonth, setViewMonth] = useState<number>(
    (initialParts[1] || 12) - 1
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadCalendarOnly() {
    try {
      const res = await fetch("/api/bias?mode=calendar", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (json.calendar) {
        setCalendarMap((prev) => ({ ...prev, ...json.calendar }));
      }
    } catch {
      // ignoruj
    }
  }

  async function loadBias(date: string, includeCalendar = false) {
    const clampedDate =
      date < MIN_DATE_KEY ? MIN_DATE_KEY : date > todayKey ? todayKey : date;
    setSelectedDate(clampedDate);
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ date: clampedDate });
      if (includeCalendar) params.set("calendar", "1");
      const res = await fetch("/api/bias?" + params.toString(), {
        cache: "no-store",
      });
      const json: BiasData & { error?: string } = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Nie udało się pobrać biasu.");
      }
      setData(json);

      if (json.dateKey && json.source !== "hourly_preview") {
        setCalendarMap((prev) => ({
          ...prev,
          ...(json.calendar || {}),
          [json.dateKey!]: {
            direction: json.direction,
            bullishPercent: json.bullishPercent,
            bearishPercent: json.bearishPercent,
            confidencePercent: json.confidencePercent,
            source: json.source,
            outcome: json.outcome ?? null,
          },
        }));
      } else if (json.calendar) {
        setCalendarMap((prev) => ({ ...prev, ...json.calendar }));
      }
    } catch (err: any) {
      setError(err?.message || "Wystąpił błąd połączenia.");
    } finally {
      setLoading(false);
    }
  }

  function syncCalendarViewToDate(dateKey: string) {
    const [y, m] = dateKey.split("-").map(Number);
    setViewYear(Math.max(MIN_YEAR, y || 2026));
    setViewMonth((m || 1) - 1);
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
    syncCalendarViewToDate(nextDate);
    loadBias(nextDate, calendarOpen);
  }

  function goToToday() {
    const currentToday = getTodayPL();
    setError(null);
    syncCalendarViewToDate(currentToday);
    loadBias(currentToday, true);
  }

  useEffect(() => {
    loadBias(todayKey, true);
  }, []);

  useEffect(() => {
    if (calendarOpen) {
      loadCalendarOnly();
    }
  }, [calendarOpen]);

  const winRateStats = useMemo(() => {
    let hits = 0;
    let total = 0;
    let neutral = 0;
    Object.values(calendarMap).forEach((entry) => {
      if (entry.direction === "NEUTRAL / RANGE") {
        neutral += 1;
        return;
      }
      if (entry.outcome && typeof entry.outcome.isHit === "boolean") {
        total += 1;
        if (entry.outcome.isHit) hits += 1;
      }
    });
    const pct = total > 0 ? Math.round((hits / total) * 100) : null;
    return { hits, total, pct, neutral };
  }, [calendarMap]);

  const highImpactNews = useMemo(() => {
    const list = data?.marketEvents?.majorNews || [];
    return list.filter((n) => HIGH_IMPACT_REGEX.test(n));
  }, [data]);

  const daysGrid = useMemo(() => {
    const daysInMonth = new Date(
      Date.UTC(viewYear, viewMonth + 1, 0)
    ).getUTCDate();

    const cells: { key: string | null; day: number | null }[] = [];
    let firstWeekdayAdded = false;

    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(Date.UTC(viewYear, viewMonth, d));
      const dow = dt.getUTCDay(); // 0 = Nd, 6 = Sb
      if (dow === 0 || dow === 6) continue;

      if (!firstWeekdayAdded) {
        const startOffset = dow - 1; // Pn = 0 .. Pt = 4
        for (let i = 0; i < startOffset; i++) {
          cells.push({ key: null, day: null });
        }
        firstWeekdayAdded = true;
      }

      const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
      cells.push({ key, day: d });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const years = useMemo(() => {
    const maxYear = Math.max(MIN_YEAR, Number(todayKey.slice(0, 4)) || 2026);
    const arr: number[] = [];
    for (let y = MIN_YEAR; y <= maxYear; y++) arr.push(y);
    return arr;
  }, [todayKey]);

  const isViewingToday = selectedDate === todayKey;
  const canGoPrevDay = selectedDate > MIN_DATE_KEY;
  const canGoNextDay = selectedDate < todayKey;
  const canGoPrevMonth = !(viewYear === MIN_YEAR && viewMonth === 0);

  const directionStyle =
    data?.direction === "BULLISH"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/40"
      : data?.direction === "BEARISH"
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-amber-500/15 text-amber-300 border-amber-500/40";

  const trendBadgeStyle =
    data?.trend?.regime === "STRONG UPTREND" ||
    data?.trend?.regime === "UPTREND"
      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
      : data?.trend?.regime === "STRONG DOWNTREND" ||
        data?.trend?.regime === "DOWNTREND"
      ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
      : "border-amber-500/40 bg-amber-500/15 text-amber-200";

  return (
    <main className="mx-auto max-w-6xl px-3 py-5 sm:px-4 sm:py-10">
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
            NQ Macro Bias Dashboard
          </h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Sesja NY 09:30–16:00 • Zapis 09:00 NY • Rozliczenie WR% o 18:00 NY
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900">
            <button
              type="button"
              onClick={() => stepDay(-1)}
              disabled={loading || !canGoPrevDay}
              title="Poprzedni dzień roboczy"
              className="px-3 py-2 text-sm font-medium text-slate-100 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              ←
            </button>
            <span className="border-x border-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">
              {selectedDate}
            </span>
            <button
              type="button"
              onClick={() => stepDay(1)}
              disabled={loading || !canGoNextDay}
              title="Następny dzień roboczy"
              className="px-3 py-2 text-sm font-medium text-slate-100 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              →
            </button>
          </div>

          {!isViewingToday && (
            <button
              type="button"
              onClick={goToToday}
              disabled={loading}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-sm font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
            >
              Wróć do dzisiaj
            </button>
          )}

          <button
            type="button"
            onClick={() => setCalendarOpen((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500"
          >
            {calendarOpen ? "Ukryj kalendarz" : "Kalendarz"}
          </button>
        </div>
      </div>

      {highImpactNews.length > 0 && (
        <div className="mb-6 rounded-2xl border border-rose-500/60 bg-rose-500/15 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-rose-300">
              ⚠️ HIGH IMPACT NEWS — ZACHOWAJ OSTROŻNOŚĆ
            </span>
            <span className="rounded-full bg-rose-500/25 px-2.5 py-0.5 text-[11px] font-semibold text-rose-200">
              Nie łap pozycji tuż przed publikacją
            </span>
          </div>
          <ul className="mt-2 space-y-1 text-sm font-medium text-rose-100">
            {highImpactNews.map((item, idx) => (
              <li key={idx}>• {item}</li>
            ))}
          </ul>
        </div>
      )}

      {calendarOpen && (
        <section className="mb-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-2.5 sm:p-5">
          <div className="mb-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center justify-between gap-2 sm:justify-start">
              <button
                type="button"
                disabled={!canGoPrevMonth}
                onClick={() => {
                  if (!canGoPrevMonth) return;
                  if (viewMonth === 0) {
                    setViewMonth(11);
                    setViewYear((y) => Math.max(MIN_YEAR, y - 1));
                  } else {
                    setViewMonth((m) => m - 1);
                  }
                }}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ←
              </button>

              <div className="text-center text-sm font-semibold text-white sm:min-w-[140px] sm:text-base">
                {MONTH_NAMES[viewMonth]} {viewYear}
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
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700"
              >
                →
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
              <div className="rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1.5 text-xs font-semibold text-slate-200">
                Win Rate (NY):{" "}
                <span
                  className={
                    winRateStats.pct === null
                      ? "text-slate-400"
                      : winRateStats.pct >= 55
                      ? "text-emerald-400"
                      : "text-rose-400"
                  }
                >
                  {winRateStats.pct !== null
                    ? `${winRateStats.pct}% (${winRateStats.hits}/${winRateStats.total})`
                    : "Brak rozliczonych"}
                </span>
                {winRateStats.neutral > 0 && (
                  <span className="ml-1.5 text-[11px] font-normal text-slate-400">
                    • neutral: {winRateStats.neutral}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  value={viewMonth}
                  onChange={(e) => setViewMonth(Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white sm:px-3 sm:text-sm"
                >
                  {MONTH_NAMES.map((name, idx) => (
                    <option key={name} value={idx}>
                      {name}
                    </option>
                  ))}
                </select>

                <select
                  value={viewYear}
                  onChange={(e) => setViewYear(Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white sm:px-3 sm:text-sm"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-5 gap-1 text-center text-[10px] font-semibold uppercase text-slate-400 sm:gap-2 sm:text-xs">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>

          <div className="mt-1 grid grid-cols-5 gap-1 sm:mt-2 sm:gap-2">
            {daysGrid.map((cell, idx) => {
              if (!cell.key || !cell.day) {
                return (
                  <div
                    key={"empty-" + idx}
                    className="h-16 rounded-lg bg-transparent sm:h-24 sm:rounded-xl"
                  />
                );
              }

              const isOutOfRange =
                cell.key > todayKey || cell.key < MIN_DATE_KEY;
              const isSelected = cell.key === selectedDate;
              const summary = calendarMap[cell.key];

              const borderColor = summary
                ? summary.direction === "BULLISH"
                  ? "border-emerald-500/60 bg-emerald-500/15"
                  : summary.direction === "BEARISH"
                  ? "border-rose-500/60 bg-rose-500/15"
                  : "border-amber-500/60 bg-amber-500/15"
                : "border-slate-800 bg-slate-950/60";

              return (
                <button
                  type="button"
                  key={cell.key}
                  disabled={isOutOfRange}
                  onClick={() => loadBias(cell.key!, true)}
                  className={
                    "flex h-16 flex-col justify-between overflow-hidden rounded-lg border p-1.5 text-left transition sm:h-24 sm:rounded-xl sm:p-2.5 " +
                    borderColor +
                    (isOutOfRange
                      ? " cursor-not-allowed opacity-30"
                      : " cursor-pointer hover:border-blue-400") +
                    (isSelected ? " ring-2 ring-blue-500" : "")
                  }
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-xs font-bold leading-none text-white sm:text-sm">
                      {cell.day}
                    </span>
                    {summary?.outcome?.isHit === true && (
                      <span
                        title={`Trafiony (${fmtPct(summary.outcome.changePercent)})`}
                        className="rounded bg-emerald-500/30 px-1 text-[10px] font-bold leading-tight text-emerald-200 sm:text-xs"
                      >
                        ✓
                      </span>
                    )}
                    {summary?.outcome?.isHit === false && (
                      <span
                        title={`Nietrafiony (${fmtPct(summary.outcome.changePercent)})`}
                        className="rounded bg-rose-500/30 px-1 text-[10px] font-bold leading-tight text-rose-200 sm:text-xs"
                      >
                        ✗
                      </span>
                    )}
                  </div>

                  {summary ? (
                    <div className="w-full space-y-0.5 leading-none">
                      <div className="flex items-center justify-between text-[10px] font-bold sm:text-[11px]">
                        <span className="text-emerald-300">
                          {summary.bullishPercent}%
                        </span>
                        <span className="text-rose-300">
                          {summary.bearishPercent}%
                        </span>
                      </div>
                      <div className="hidden text-[10px] text-slate-300 sm:block">
                        Pewność:{" "}
                        <strong className="text-white">
                          {summary.confidencePercent}%
                        </strong>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[10px] text-slate-600 sm:text-[11px]">
                      —
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {error && (
        <div className="mb-6 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center text-slate-400">
          Pobieram dane rynkowe, trend D1, newsy i generuję bias dla NQ...
        </div>
      ) : null}

      {data && (
        <div className="space-y-6">
          {data.marketEvents && (
            <section
              className={
                "rounded-2xl border p-4 sm:p-5 " +
                (data.marketEvents.isBankHoliday
                  ? "border-amber-500/50 bg-amber-500/10"
                  : "border-slate-800 bg-slate-900/70")
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                  Newsy, Bank Holiday i Godziny Sesji NQ
                </h2>
                <div className="flex flex-wrap gap-2 text-xs font-semibold">
                  <span
                    className={
                      "rounded-full border px-3 py-1 " +
                      (data.marketEvents.isBankHoliday
                        ? "border-amber-400/50 bg-amber-500/20 text-amber-200"
                        : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300")
                    }
                  >
                    {data.marketEvents.isBankHoliday
                      ? "⚠️ BANK HOLIDAY / NIETYPOWA SESJA"
                      : "Brak Bank Holiday"}
                  </span>
                  <span className="rounded-full border border-blue-500/40 bg-blue-500/15 px-3 py-1 text-blue-300">
                    Zamknięcie: {data.marketEvents.sessionClosePL}
                  </span>
                </div>
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div>
                  <div className="text-xs font-semibold uppercase text-slate-400">
                    Kluczowe newsy makro i godziny (CPI / PPI / FOMC / NFP)
                  </div>
                  {data.marketEvents.majorNews.length > 0 ? (
                    <ul className="mt-2 space-y-1.5 text-sm text-amber-200">
                      {data.marketEvents.majorNews.map((n, i) => (
                        <li
                          key={i}
                          className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5"
                        >
                          {n}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-sm text-slate-300">
                      Brak głównych publikacji makroekonomicznych wysokiego ryzyka na ten dzień.
                    </p>
                  )}
                </div>

                <div>
                  <div className="text-xs font-semibold uppercase text-slate-400">
                    Wpływ na zmienność / Trading
                  </div>
                  <p className="mt-2 text-sm text-slate-200">
                    {data.marketEvents.tradingNote}
                  </p>
                </div>
              </div>
            </section>
          )}

          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
            <div className="grid gap-5 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs uppercase tracking-wider text-slate-400">
                      Główny Bias NQ — Sesja NY 09:30–16:00{" "}
                      {data.dateKey ? "(" + data.dateKey + ")" : ""}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <span
                        className={
                          "rounded-full border px-4 py-1 text-sm font-semibold " +
                          directionStyle
                        }
                      >
                        {data.direction}
                      </span>
                      <span className="text-sm text-slate-300">
                        Pewność sygnału:{" "}
                        <strong className="text-white">
                          {data.confidencePercent}%
                        </strong>
                      </span>
                      {data.outcome && (
                        <span
                          className={
                            "rounded-full border px-3 py-0.5 text-xs font-semibold " +
                            (data.outcome.isHit === true
                              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                              : data.outcome.isHit === false
                              ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                              : "border-slate-600 bg-slate-800 text-slate-300")
                          }
                        >
                          {data.outcome.isHit === true
                            ? `✓ Trafiony (${fmtPct(data.outcome.changePercent)})`
                            : data.outcome.isHit === false
                            ? `✗ Nietrafiony (${fmtPct(data.outcome.changePercent)})`
                            : `Sesja NY: ${fmtPct(data.outcome.changePercent)}`}
                          {data.outcome.open0930 && data.outcome.close1600
                            ? ` • ${data.outcome.open0930} → ${data.outcome.close1600}`
                            : ""}
                        </span>
                      )}
                      {data.source && (
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                          {data.source === "live_pre_ny_0900"
                            ? `ZAPIS 09:00 NY${
                                data.preNyTimePL
                                  ? " (" + data.preNyTimePL + " PL)"
                                  : ""
                              }`
                            : data.source === "hourly_preview"
                            ? "PODGLĄD (MAX 1/H)"
                            : `SYMULACJA 09:00 NY${
                                data.preNyTimePL
                                  ? " (" + data.preNyTimePL + " PL)"
                                  : ""
                              }`}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-right text-xs text-slate-400">
                    <div>
                      Zapisano: {new Date(data.updatedAt).toLocaleString("pl-PL")}
                    </div>
                    <div className="mt-1">
                      {data.modelUsed ? `Model: ${data.modelUsed} • ` : ""}
                      Newsy: {data.headlinesCount}
                    </div>
                  </div>
                </div>

                <div className="mt-5">
                  <div className="mb-2 flex justify-between text-sm font-medium">
                    <span className="text-emerald-400">
                      Bullish {data.bullishPercent}%
                    </span>
                    <span className="text-rose-400">
                      Bearish {data.bearishPercent}%
                    </span>
                  </div>
                  <div className="flex h-4 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="bg-emerald-500 transition-all duration-500"
                      style={{ width: data.bullishPercent + "%" }}
                    />
                    <div
                      className="bg-rose-500 transition-all duration-500"
                      style={{ width: data.bearishPercent + "%" }}
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 lg:col-span-5">
                <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                  Kiedy ten bias przestaje działać (Invalidation)
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-100">
                  {data.invalidation}
                </p>
                <div className="mt-3 border-t border-amber-500/20 pt-2.5 text-xs text-amber-100/90">
                  <strong className="text-amber-300">Wniosek: </strong>
                  {data.direction === "BEARISH"
                    ? `Przewaga podaży (${data.bearishPercent}%), pewność ${data.confidencePercent}%. Warunek trafienia: zamknięcie 16:00 NY pod otwarciem 09:30 NY.`
                    : data.direction === "BULLISH"
                    ? `Przewaga popytu (${data.bullishPercent}%), pewność ${data.confidencePercent}%. Warunek trafienia: zamknięcie 16:00 NY nad otwarciem 09:30 NY.`
                    : `Brak wyraźnej przewagi (pewność ${data.confidencePercent}%). Rynek jest w równowadze — czekaj na wybicie kierunku.`}
                </div>
              </div>
            </div>
          </section>

          {data.trend ? (
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                  Trend & Struktura (D1 — NQ=F)
                </h2>
                <span
                  className={
                    "rounded-full border px-3 py-1 text-xs font-semibold " +
                    trendBadgeStyle
                  }
                >
                  {data.trend.regime}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-xs text-slate-400">
                    Średnie (EMA20 / SMA50 / 200)
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">EMA 20:</span>
                      <span
                        className={
                          data.trend.aboveEma20
                            ? "font-medium text-emerald-400"
                            : "font-medium text-rose-400"
                        }
                      >
                        {data.trend.ema20 ?? "—"}{" "}
                        {data.trend.aboveEma20 ? "↑" : "↓"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">SMA 50:</span>
                      <span
                        className={
                          data.trend.aboveSma50
                            ? "font-medium text-emerald-400"
                            : "font-medium text-rose-400"
                        }
                      >
                        {data.trend.sma50 ?? "—"}{" "}
                        {data.trend.aboveSma50 ? "↑" : "↓"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">SMA 200:</span>
                      <span
                        className={
                          data.trend.aboveSma200
                            ? "font-medium text-emerald-400"
                            : "font-medium text-rose-400"
                        }
                      >
                        {data.trend.sma200 ?? "—"}{" "}
                        {data.trend.aboveSma200 ? "↑" : "↓"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-xs text-slate-400">
                    Momentum & RSI (14)
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">5D:</span>
                      <span
                        className={
                          (data.trend.change5d ?? 0) >= 0
                            ? "font-medium text-emerald-400"
                            : "font-medium text-rose-400"
                        }
                      >
                        {fmtPct(data.trend.change5d)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">20D:</span>
                      <span
                        className={
                          (data.trend.change20d ?? 0) >= 0
                            ? "font-medium text-emerald-400"
                            : "font-medium text-rose-400"
                        }
                      >
                        {fmtPct(data.trend.change20d)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">RSI 14:</span>
                      <span
                        className={
                          "font-semibold " +
                          ((data.trend.rsi14 ?? 50) > 70
                            ? "text-rose-400"
                            : (data.trend.rsi14 ?? 50) < 30
                            ? "text-emerald-400"
                            : "text-white")
                        }
                      >
                        {data.trend.rsi14 ?? "—"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-xs text-slate-400">
                    Poprzedni dzień (PDH/PDL)
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">PDH:</span>
                      <span className="font-medium text-slate-200">
                        {data.trend.pdh ?? "—"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">PDL:</span>
                      <span className="font-medium text-slate-200">
                        {data.trend.pdl ?? "—"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Pozycja:</span>
                      <span className="font-medium text-blue-300">
                        {data.trend.vsPrevDay === "ABOVE_PDH"
                          ? "Nad PDH"
                          : data.trend.vsPrevDay === "BELOW_PDL"
                          ? "Pod PDL"
                          : data.trend.vsPrevDay === "INSIDE_RANGE"
                          ? "W środku"
                          : "—"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="text-xs text-slate-400">
                    Siła NQ vs ES (5D)
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">ES 5D:</span>
                      <span className="font-medium text-slate-200">
                        {fmtPct(data.trend.esChange5d)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Spread:</span>
                      <span
                        className={
                          (data.trend.nqVsEs5d ?? 0) >= 0
                            ? "font-semibold text-emerald-400"
                            : "font-semibold text-rose-400"
                        }
                      >
                        {fmtPct(data.trend.nqVsEs5d)}
                      </span>
                    </div>
                    <div className="pt-0.5 text-[11px] text-slate-400">
                      {(data.trend.nqVsEs5d ?? 0) > 0
                        ? "NQ prowadzi rynek"
                        : (data.trend.nqVsEs5d ?? 0) < 0
                        ? "NQ słabszy od S&P"
                        : "Remis z S&P"}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          ) : (
            <section className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs text-amber-200">
              Brak danych struktury D1 (Yahoo Finance nie zwróciło historii świec dla NQ=F / ES=F).
            </section>
          )}

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {data.markets.map((m) => {
              const isPos = (m.changePercent ?? 0) > 0;
              const isNeg = (m.changePercent ?? 0) < 0;
              return (
                <div
                  key={m.symbol}
                  className="rounded-xl border border-slate-800 bg-slate-900/60 p-4"
                >
                  <div className="text-xs text-slate-400">
                    {SYMBOL_LABELS[m.symbol] || m.symbol}
                  </div>
                  <div className="mt-1 text-lg font-semibold text-white">
                    {m.price !== null ? m.price.toFixed(2) : "—"}
                  </div>
                  <div
                    className={
                      "mt-1 text-xs font-medium " +
                      (isPos
                        ? "text-emerald-400"
                        : isNeg
                        ? "text-rose-400"
                        : "text-slate-400")
                    }
                  >
                    {m.changePercent !== null
                      ? (m.changePercent > 0 ? "+" : "") + m.changePercent + "%"
                      : "Brak danych"}
                  </div>
                </div>
              );
            })}
          </section>

          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
              Sytuacja na świecie (TL;DR)
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-200">
              {data.worldSummary}
            </p>
          </section>

          <section className="grid gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-emerald-500/20 bg-slate-900/70 p-5">
              <h3 className="text-sm font-semibold text-emerald-400">
                Co wspiera NQ (Bullish)
              </h3>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-200">
                {data.bullishDrivers.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border border-rose-500/20 bg-slate-900/70 p-5">
              <h3 className="text-sm font-semibold text-rose-400">
                Co ciąży NQ (Bearish / Ryzyka)
              </h3>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-200">
                {data.bearishDrivers.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
