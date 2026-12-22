"use client";

import { useEffect, useState } from "react";

type MarketItem = {
  symbol: string;
  price: number | null;
  changePercent: number | null;
};

type BiasData = {
  updatedAt: string;
  dateKey?: string;
  dates?: string[];
  direction: "BULLISH" | "BEARISH" | "NEUTRAL / RANGE";
  bullishPercent: number;
  bearishPercent: number;
  confidencePercent: number;
  worldSummary: string;
  bullishDrivers: string[];
  bearishDrivers: string[];
  invalidation: string;
  markets: MarketItem[];
  headlinesCount: number;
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

export default function HomePage() {
  const [data, setData] = useState<BiasData | null>(null);
  const [dates, setDates] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadBias(date?: string) {
    setLoading(true);
    setError(null);
    try {
      const url = date ? "/api/bias?date=" + encodeURIComponent(date) : "/api/bias";
      const res = await fetch(url, { cache: "no-store" });
      const json = await res.json();
      if (Array.isArray(json.dates)) {
        setDates(json.dates);
      }
      if (!res.ok) {
        throw new Error(json.error || "Nie udało się pobrać biasu.");
      }
      setData(json);
      if (json.dateKey) {
        setSelectedDate(json.dateKey);
      }
    } catch (err: any) {
      setError(err?.message || "Wystąpił błąd połączenia.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBias();
  }, []);

  const directionStyle =
    data?.direction === "BULLISH"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/40"
      : data?.direction === "BEARISH"
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-amber-500/15 text-amber-300 border-amber-500/40";

  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            NQ Macro Bias Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Główny kierunek i sentyment dla Nasdaq 100 (AI + korelacje + newsy)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedDate}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedDate(val);
              if (val) loadBias(val);
            }}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200"
          >
            {dates.length === 0 && <option value="">Historia (dzisiaj)</option>}
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <button
            onClick={() => loadBias()}
            disabled={loading}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? "Analizuję rynek..." : "Odśwież analizę"}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center text-slate-400">
          Pobieram dane rynkowe, nagłówki ze świata i proszę Gemini o ocenę biasu dla NQ...
        </div>
      ) : null}

      {data && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-wider text-slate-400">
                  Główny Bias NQ {data.dateKey ? "(" + data.dateKey + ")" : ""}
                </p>
                <div className="mt-2 flex items-center gap-3">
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
                </div>
              </div>

              <div className="text-right text-xs text-slate-400">
                <div>
                  Aktualizacja:{" "}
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
