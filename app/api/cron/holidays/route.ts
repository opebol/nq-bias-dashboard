import { NextResponse } from "next/server";
import { Redis } from "@upstash/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REDIS_KEY = "mnq:journal:state:v1";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const CME_BANK_HOLIDAYS: Record<number, Record<string, string[]>> = {
  2026: {
    January: ["1", "19"],
    April: ["3"],
    May: ["25"],
    June: ["19"],
    July: ["3"],
    September: ["7"],
    November: ["26"],
    December: ["25"],
  },
  2027: {
    January: ["1", "18"],
    March: ["26"],
    May: ["31"],
    June: ["18"],
    July: ["5"],
    September: ["6"],
    November: ["25"],
    December: ["24"],
  },
};

function cleanEnvValue(v?: string): string {
  return (v || "").trim().replace(/^["']|["']$/g, "");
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
  if (!url || !token) return null;
  return new Redis({ url, token });
}

function mergeHolidaysIntoState(
  state: Record<string, unknown>,
  years: number[],
  onlyMonth?: { year: number; month: string }
) {
  const currentMap =
    state.noTradeDays && typeof state.noTradeDays === "object"
      ? (state.noTradeDays as Record<string, string[]>)
      : {};
  const nextMap: Record<string, string[]> = { ...currentMap };

  const targets = onlyMonth
    ? [{ year: onlyMonth.year, month: onlyMonth.month, days: CME_BANK_HOLIDAYS[onlyMonth.year]?.[onlyMonth.month] || [] }]
    : years.flatMap((y) =>
        Object.entries(CME_BANK_HOLIDAYS[y] || {}).map(([month, days]) => ({
          year: y,
          month,
          days,
        }))
      );

  for (const item of targets) {
    if (!item.days.length) continue;
    const key = `${item.year}-${item.month}`;
    const merged = Array.from(new Set([...(nextMap[key] || []), ...item.days])).sort(
      (a, b) => Number(a) - Number(b)
    );
    nextMap[key] = merged;
  }

  return {
    ...state,
    noTradeDays: nextMap,
    updatedAt: new Date().toISOString(),
  };
}

export async function GET(req: Request) {
  const secret = cleanEnvValue(process.env.CRON_SECRET);
  if (secret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  const redis = getRedis();
  if (!redis) {
    return NextResponse.json(
      { error: "Brak konfiguracji Upstash Redis." },
      { status: 503 }
    );
  }

  try {
    const url = new URL(req.url);
    const backfill = url.searchParams.get("backfill") === "1";

    const existing = (await redis.get<Record<string, unknown>>(REDIS_KEY)) || {};

    let updatedState: Record<string, unknown>;
    if (backfill) {
      updatedState = mergeHolidaysIntoState(existing, [2026, 2027]);
    } else {
      const now = new Date();
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Europe/Warsaw",
        year: "numeric",
        month: "long",
      }).formatToParts(now);
      const year = Number(parts.find((p) => p.type === "year")?.value || now.getUTCFullYear());
      const monthRaw = parts.find((p) => p.type === "month")?.value || MONTHS[now.getUTCMonth()];
      const month = MONTHS.includes(monthRaw) ? monthRaw : MONTHS[now.getUTCMonth()];
      updatedState = mergeHolidaysIntoState(existing, [year], { year, month });
    }

    await redis.set(REDIS_KEY, updatedState);

    return NextResponse.json({
      ok: true,
      mode: backfill ? "backfill_2026_2027" : "current_month",
      noTradeDays: updatedState.noTradeDays,
    });
  } catch (e: unknown) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Błąd zapisu świąt do Redis." },
      { status: 500 }
    );
  }
}
