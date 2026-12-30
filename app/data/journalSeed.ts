import type { TradeEntry } from "../api/journal/route";
import seed2026 from "../../journal_seed_2026.json";

export const SPREADSHEET_SETUPS = [
  "10:00",
  "bpr",
  "ck zone",
  "fib",
  "flipped rb",
  "ko fib",
  "oob",
  "triple rej",
  "vwap",
] as const;

export const SPREADSHEET_SEED_TRADES: TradeEntry[] = (seed2026 as TradeEntry[]).filter(
  (t) => (t.setup || "").trim().toLowerCase() !== "ko ft"
);
