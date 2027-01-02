import type { AccountEntry, AccountTypeSetting, JournalState } from "../components/JournalSection";

export type AccountAlertReason = {
  code: "CONSISTENCY_BREACH" | "PAYOUT_FLAG";
  label: string;
  detail: string;
};

export type EvaluatedAccountAlert = {
  accountId: string;
  accountType: string;
  signature: string;
  reasons: AccountAlertReason[];
};

export function evaluateAccountAlerts(state: JournalState): EvaluatedAccountAlert[] {
  const typesByName = new Map<string, AccountTypeSetting>();
  for (const at of state.accountTypes || []) {
    typesByName.set(at.name.trim().toLowerCase(), at);
  }

  const alerts: EvaluatedAccountAlert[] = [];

  for (const acc of state.accounts || []) {
    const typeCfg = typesByName.get((acc.accountType || "").trim().toLowerCase());
    const reasons: AccountAlertReason[] = [];

    const limit = Number(acc.consistencyLimitPct) || Number(typeCfg?.consistencyLimitPct) || 30;
    const profit = Number(acc.profit) || 0;
    const maxDaily = Number(acc.maxDailyProfit) || 0;

    if (profit > 0 && limit > 0) {
      const ratioPct = (maxDaily / profit) * 100;
      if (ratioPct > limit) {
        reasons.push({
          code: "CONSISTENCY_BREACH",
          label: `Consistency ${ratioPct.toFixed(0)}% > ${limit}%`,
          detail: `Profit $${profit.toFixed(0)}, Max Daily $${maxDaily.toFixed(0)}`,
        });
      }
    }

    const flagAfter = Number(typeCfg?.flagAfterPayouts) || 0;
    const payoutsCount = Number(acc.payouts) || 0;
    if (flagAfter > 0 && payoutsCount >= flagAfter) {
      reasons.push({
        code: "PAYOUT_FLAG",
        label: `Flag po wypłatach (${payoutsCount}/${flagAfter})`,
        detail: `Typ konta: ${acc.accountType}`,
      });
    }

    if (reasons.length > 0) {
      const signature = reasons
        .map((r) => `${r.code}:${r.label}`)
        .sort()
        .join("|");
      alerts.push({
        accountId: acc.id,
        accountType: acc.accountType,
        signature,
        reasons,
      });
    }
  }

  return alerts;
}

export function formatTelegramAlertMessage(alerts: EvaluatedAccountAlert[]): string {
  const lines: string[] = ["🚨 <b>MNQ Dashboard — Alert konta</b>", ""];
  for (const item of alerts) {
    lines.push(`• <b>${escapeHtml(item.accountId)}</b> (${escapeHtml(item.accountType)})`);
    for (const r of item.reasons) {
      lines.push(`  - ${escapeHtml(r.label)} — <i>${escapeHtml(r.detail)}</i>`);
    }
  }
  return lines.join("\n");
}

function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function updateAccountAlertsField(state: JournalState): AccountEntry[] {
  const typesByName = new Map<string, AccountTypeSetting>();
  for (const at of state.accountTypes || []) {
    typesByName.set(at.name.trim().toLowerCase(), at);
  }

  return (state.accounts || []).map((acc) => {
    const typeCfg = typesByName.get((acc.accountType || "").trim().toLowerCase());
    const limit = Number(acc.consistencyLimitPct) || Number(typeCfg?.consistencyLimitPct) || 30;
    const tags: string[] = [];

    if (acc.profit > 0 && (acc.maxDailyProfit / acc.profit) * 100 > limit) {
      const ratio = (acc.maxDailyProfit / acc.profit) * 100;
      tags.push(`⚠️ ${ratio.toFixed(0)}% > ${limit}%`);
    }

    const flagAfter = Number(typeCfg?.flagAfterPayouts) || 0;
    if (flagAfter > 0 && (Number(acc.payouts) || 0) >= flagAfter) {
      tags.push(`🚩 Payouts ${acc.payouts}/${flagAfter}`);
    }

    return {
      ...acc,
      alert: tags.length > 0 ? tags.join(" • ") : "OK",
    };
  });
}
