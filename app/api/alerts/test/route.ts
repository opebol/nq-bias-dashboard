import { NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import { dispatchTelegramAccountAlerts } from "../../../../lib/telegramNotify";
import type { JournalState } from "../../../../components/JournalSection";

const JOURNAL_KEY = "mnq:journal:state:v1";

export async function POST() {
  try {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) {
      return NextResponse.json({ error: "Brak konfiguracji Upstash Redis." }, { status: 500 });
    }

    const redis = new Redis({ url, token });
    const state = await redis.get<JournalState>(JOURNAL_KEY);
    if (!state) {
      return NextResponse.json({ error: "Brak zapisanego stanu journala w Redis." }, { status: 404 });
    }

    const result = await dispatchTelegramAccountAlerts(state, { force: true });
    return NextResponse.json({ ok: true, result });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Błąd wysyłki testowego alertu." },
      { status: 500 }
    );
  }
}
