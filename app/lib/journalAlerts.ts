import { Redis } from "@upstash/redis";

export type AlertAccountEntry = {
  id: string;
  accountType: string;
  consistencyLimitPct?: number;
  profit: number;
  maxDailyProfit: number;
  payouts: number;
  alert: string;
};

export type AlertAccountTypeSetting = {
  id: string;
  name: string;
  profitSplitPct: number;
  flagAfterPayouts: number;
  consistencyLimitPct: number;
};

export type AlertJournalState = {
  accountTypes: AlertAccountTypeSetting[];
  accounts: AlertAccountEntry[];
};

type AlertSnapshot = Record<string, string>;

const SNAPSHOT_KEY = "mnq:journal:alerts:snapshot:v1";

function cleanEnvValue(v?: string): string {
  return (v || "").trim().replace(/^["']|["']$/g, "");
}

function getRedisClient(): Redis | null {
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

export function resolveAccountConsistencyLimit(
  account: AlertAccountEntry,
  accountTypes: AlertAccountTypeSetting[]
): number {
  const typeCfg = accountTypes.find((t) => t.name === account.accountType);
  if (typeCfg && Number.isFinite(Number(typeCfg.consistencyLimitPct))) {
    return Number(typeCfg.consistencyLimitPct);
  }
  return Number(account.consistencyLimitPct ?? 30);
}

export function evaluateAccountFlags(
  account: AlertAccountEntry,
  accountTypes: AlertAccountTypeSetting[]
): string[] {
  const flags: string[] = [];
  const typeCfg = accountTypes.find((t) => t.name === account.accountType);

  const limit = resolveAccountConsistencyLimit(account, accountTypes);
  if (account.profit > 0 && limit > 0) {
    const pct = (account.maxDailyProfit / account.profit) * 100;
    if (pct > limit) {
      flags.push(`CONSISTENCY ${pct.toFixed(0)}% > ${limit}%`);
    }
  }

  // Alert tylko dokładnie 1 wypłatę przed maksimum (0 lub 1 = wyłączone)
  const flagAfter = Number(typeCfg?.flagAfterPayouts ?? 0);
  if (flagAfter > 1 && account.payouts === flagAfter - 1) {
    flags.push(`PAYOUT_FLAG ${account.payouts}/${flagAfter} wypłat (1 przed max)`);
  }

  return flags;
}

export async function dispatchJournalAlerts(
  state: AlertJournalState
): Promise<{ sent: number; skipped: number; reason?: string }> {
  const botToken = cleanEnvValue(process.env.TELEGRAM_BOT_TOKEN);
  const chatId = cleanEnvValue(process.env.TELEGRAM_CHAT_ID);
  if (!botToken || !chatId) {
    return { sent: 0, skipped: 0, reason: "missing_telegram_env" };
  }

  const redis = getRedisClient();
  let prevSnapshot: AlertSnapshot = {};
  if (redis) {
    try {
      const raw = await redis.get<AlertSnapshot | string>(SNAPSHOT_KEY);
      if (typeof raw === "string") {
        prevSnapshot = JSON.parse(raw) as AlertSnapshot;
      } else if (raw && typeof raw === "object") {
        prevSnapshot = raw;
      }
    } catch {
      prevSnapshot = {};
    }
  }

  const nextSnapshot: AlertSnapshot = {};
  const messages: string[] = [];
  let skipped = 0;

  for (const acc of state.accounts || []) {
    const flags = evaluateAccountFlags(acc, state.accountTypes || []);
    const signature = flags.slice().sort().join("|");
    nextSnapshot[acc.id] = signature;

    if (!signature) continue;
    if (prevSnapshot[acc.id] === signature) {
      skipped += 1;
      continue;
    }

    messages.push(`• <b>${acc.id}</b> (${acc.accountType}): ${flags.join(" • ")}`);
  }

  if (redis) {
    try {
      await redis.set(SNAPSHOT_KEY, nextSnapshot);
    } catch {
      // nie blokuj wysyłki Telegrama
    }
  }

  if (messages.length === 0) {
    return { sent: 0, skipped };
  }

  const text = ["🚨 <b>MNQ Dashboard — Alert konta</b>", ...messages].join("\n");
  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });

  if (!res.ok) {
    return { sent: 0, skipped, reason: `telegram_http_${res.status}` };
  }

  return { sent: messages.length, skipped };
}
