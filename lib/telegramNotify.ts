import { Redis } from "@upstash/redis";
import { evaluateAccountAlerts, formatTelegramAlertMessage } from "./accountAlerts";
import type { JournalState } from "../components/JournalSection";

const ALERT_STATE_KEY = "mnq:alerts:sent_signatures_v1";

function getRedisClient(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}

export async function dispatchTelegramAccountAlerts(
  state: JournalState,
  options?: { force?: boolean }
): Promise<{ sent: boolean; alertedCount: number; reason?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    return { sent: false, alertedCount: 0, reason: "missing_telegram_env" };
  }

  const evaluated = evaluateAccountAlerts(state);
  const redis = getRedisClient();

  let prevMap: Record<string, string> = {};
  if (redis) {
    try {
      const raw = await redis.get<Record<string, string>>(ALERT_STATE_KEY);
      if (raw && typeof raw === "object") prevMap = raw;
    } catch {
      // brak blokady zapisu przy błędzie odczytu
    }
  }

  const nextMap: Record<string, string> = {};
  const toNotify = evaluated.filter((item) => {
    nextMap[item.accountId] = item.signature;
    if (options?.force) return true;
    return prevMap[item.accountId] !== item.signature;
  });

  if (redis) {
    try {
      await redis.set(ALERT_STATE_KEY, nextMap);
    } catch {
      // ignoruj błąd deduplikacji
    }
  }

  if (toNotify.length === 0) {
    return { sent: false, alertedCount: 0, reason: "no_new_or_changed_alerts" };
  }

  const text = formatTelegramAlertMessage(toNotify);
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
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
    const body = await res.text().catch(() => "");
    return { sent: false, alertedCount: toNotify.length, reason: `telegram_http_${res.status}:${body}` };
  }

  return { sent: true, alertedCount: toNotify.length };
}
