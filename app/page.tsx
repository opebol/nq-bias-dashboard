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

type CalendarSummary = {
  direction: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE";
  bullishPercent: number;
  bearishPercent: number;
  confidencePercent: number;
};

type BiasData = {
  updatedAt: string;
  dateKey?: string;
  source?: string;
  direction: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE";
  bullishPercent: number;
  bearishPercent: number;
  confidencePercent: number;
  worldSummary: string;
  bullishDrivers: string[];
  bearishDrivers: string[];
  invalidation: string;
  marketEvents?: MarketEvents;
  markets: MarketItem[];
  headlinesCount: number;
  calendar?: Record<string, CalendarSummary>;
};

const SYMBOL_LABELS: Record<string, string> = {
  "NQ=F": "Nasdaq 100",
  "ES=F": "S&P 500",
  "^TNX": "Obligacje 10Y",
  "DX-Y.NYB": "Dolar (DXY)",
  "^VIX": "Strach (VIX)",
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

const WEEKDAYS = ["Pn", "Wt", "Śr", "Cz", "Pt", "Sb", "Nd"];

function getTodayPL() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Warsaw",
  });
}

function pad2(n: number) {
  return n < 10 ? "0" + n : String(n);
}

export default function HomePage() {
  const todayKey = getTodayPL();
  const [data, setData] = useState<BiasData | null>(null);
  const [calendarMap, setCalendarMap] = useState<Record<string, CalendarSummary>>({});
  const [selectedDate, setSelectedDate] = useState<string>(todayKey);
  const [calendarOpen, setCalendarOpen] = useState<boolean>(false);

  const initialParts = todayKey.split("-").map(Number);
  const [viewYear, setViewYear] = useState<number>(initialParts[0] || 2026);
  const [viewMonth, setViewMonth] = useState<number>((initialParts[1] || 12) - 1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadBias(date: string, refresh = false) {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ date });
      if (refresh) params.set("refresh", "1");
      const res = await fetch("/api/bias?" + params.toString(), {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Nie udało się pobrać biasu.");
      }
      setData(json);
      if (json.calendar) {
        setCalendarMap(json.calendar);
      }
    } catch (err: any) {
      setError(err?.message || "Wystąpił błąd połączenia.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBias(selectedDate);
  }, []);

  const daysGrid = useMemo(() => {
    const firstDay = new Date(Date.UTC(viewYear, viewMonth, 1));
    const startOffset = (firstDay.getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();

    const cells: { key: string | null; day: number | null }[] = [];
    for (let i = 0; i < startOffset; i++) {
      cells.push({ key: null, day: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
      cells.push({ key, day: d });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const years = useMemo(() => {
    const arr: number[] = [];
    for (let y = viewYear - 3; y <= viewYear + 1; y++) arr.push(y);
    return arr;
  }, [viewYear]);

  const directionStyle =
    data?.direction === "BULLISH"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/40"
      : data?.direction === "BEARISH"
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-amber-500/15 text-amber-300 border-amber-500/40";

  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            NQ Macro Bias Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Auto-aktualizacja: Pn–Pt 09:00 NY (30 min przed otwarciem) • Kliknij dzień w kalendarzu, aby zobaczyć bias i newsy
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setCalendarOpen((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500"
          >
            {calendarOpen ? "Ukryj kalendarz" : `Kalendarz (${selectedDate})`}
          </button>

          <button
            onClick={() => loadBias(selectedDate, true)}
            disabled={loading}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? "Analizuję..." : "Odśwież dzień"}
          </button>
        </div>
      </div>

      {calendarOpen && (
        <section className="mb-8 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  if (viewMonth === 0) {
                    setViewMonth(11);
                    setViewYear((y) => y - 1);
                  } else {
                    setViewMonth((m) => m - 1);
                  }
                }}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700"
              >
                ←
              </button>

              <div className="min-w-[140px] text-center text-base font-semibold text-white">
                {MONTH_NAMES[viewMonth]} {viewYear}
              </div>

              <button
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

            <div className="flex items-center gap-2">
              <select
                value={viewMonth}
                onChange={(e) => setViewMonth(Number(e.target.value))}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white"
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
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white"
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-2 text-center text-xs font-semibold text-slate-400">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>

          <div className="mt-2 grid grid-cols-7 gap-2">
            {daysGrid.map((cell, idx) => {
              if (!cell.key || !cell.day) {
                return <div key={"empty-" + idx} className="h-24 rounded-xl bg-transparent" />;
              }

              const isFuture = cell.key > todayKey;
              const isSelected = cell.key === selectedDate;
              const summary = calendarMap[cell.key];

              const borderColor = summary
                ? summary.direction === "BULLISH"
                  ? "border-emerald-500/50 bg-emerald-500/10"
                  : summary.direction === "BEARISH"
                  ? "border-rose-500/50 bg-rose-500/10"
                  : "border-amber-500/50 bg-amber-500/10"
                : "border-slate-800 bg-slate-950/60";

              return (
                <div
                  key={cell.key}
                  onClick={() => {
                    if (isFuture) return;
                    setSelectedDate(cell.key!);
                    loadBias(cell.key!);
                  }}
                  className={
                    "flex h-24 flex-col justify-between rounded-xl border p-2.5 transition " +
                    borderColor +
                    (isFuture
                      ? " cursor-not-allowed opacity-35"
                      : " cursor-pointer hover:border-blue-400") +
                    (isSelected ? " ring-2 ring-blue-500" : "")
                  }
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-white">{cell.day}</span>
                    {cell.key === todayKey && (
                      <span className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                        DZIŚ
                      </span>
                    )}
                  </div>

                  {summary ? (
                    <div className="space-y-0.5 text-[11px] leading-tight">
                      <div className="flex justify-between font-semibold">
                        <span className="text-emerald-400">B {summary.bullishPercent}%</span>
                        <span className="text-rose-400">S {summary.bearishPercent}%</span>
                      </div>
                      <div className="text-slate-300">
                        Pewność: <strong className="text-white">{summary.confidencePercent}%</strong>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500">
                      {isFuture ? "Przyszłość" : "Kliknij, by policzyć"}
                    </div>
                  )}
                </div>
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
          Pobieram dane rynkowe, newsy i generuję bias dla NQ...
        </div>
      ) : null}

      {data && (
        <div className="space-y-6">
          {data.marketEvents && (
            <section
              className={
                "rounded-2xl border p-5 " +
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
                    Kluczowe newsy makro (CPI / PPI / FOMC / NFP)
                  </div>
                  {data.marketEvents.majorNews.length > 0 ? (
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-200">
                      {data.marketEvents.majorNews.map((n, i) => (
                        <li key={i}>{n}</li>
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

          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-wider text-slate-400">
                  Główny Bias NQ {data.dateKey ? "(" + data.dateKey + ")" : ""}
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
                    <strong className="text-white">{data.confidencePercent}%</strong>
                  </span>
                  {data.source && (
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                      {data.source === "live_1500"
                        ? "ZAPIS 15:00"
                        : "SYMULACJA 15:00"}
                    </span>
                  )}
                </div>
              </div>

              <div className="text-right text-xs text-slate-400">
                <div>
                  Zapisano:{" "}
                  {new Date(data.updatedAt).toLocaleString("pl-PL")}
                </div>
                <div className="mt-1">
                  Przeanalizowane newsy: {data.headlinesCount}
                </div>
              </div>
            </div>

            <div className="mt-6">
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
          </section>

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

          <section className="rounded-2xl border border-amber-500/25 bg-amber-500/5 p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
              Co neguje ten bias (Invalidation)
            </h3>
            <p className="mt-1.5 text-sm text-slate-200">{data.invalidation}</p>
          </section>
        </div>
      )}
    </main>
  );
}
