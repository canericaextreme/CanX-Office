/**
 * Spending authority for Office builds (John, 1 Jan 2027): the saved daily
 * allowance IS the authorization. Work inside it proceeds without asking; work
 * that would pass it waits for money and resumes by itself.
 *
 * The database decides (canx_private.spend_reserve). This file only asks, and
 * fails closed: if the ledger cannot answer, nothing paid is sent.
 */
import type { BackendConfig } from './canx-backend.server';

export type Rpc = (token: string, name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; body: unknown }>;
/** Planning rate for US-priced work, deliberately above the real rate so a reservation is never too small. */
export const USD_TO_CAD_PLANNING = 1.5;
/** Canadian cents held per build. Claude: its enforced US$2 cap. Codex has no enforced cap, so this is an estimate. */
export const BUILD_RESERVE_CENTS = { claude: 300, codex: 300 } as const;

export interface SpendDecision { allowed: boolean; waiting: boolean; detail: string; resumesAt?: string }
export interface BuildSpend {
  reserve(token: string, builder: 'claude' | 'codex', ref: string): Promise<SpendDecision>;
  /** Recorded before the send. False means: do not send. */
  begin(token: string, ref: string): Promise<boolean>;
  attach(token: string, ref: string, runId: number): Promise<void>;
  /** Works only while no send has begun; the database refuses anything else. */
  release(token: string, ref: string): Promise<void>;
  /** The outcome only. What it cost is recorded by the server, never by a caller. */
  settle(token: string, runId: number, outcome: string): Promise<void>;
}

const obj = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? v : 0;
export const cad = (cents: number): string => `C$${(cents / 100).toFixed(2)}`;
const when = (iso: unknown): string => {
  const d = new Date(String(iso ?? ''));
  return Number.isNaN(d.getTime()) ? 'when the limit resets' : d.toLocaleString('en-CA', { timeZone: 'America/Whitehorse', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' (your time)';
};
const LIMIT_WORDS: Record<string, string> = { daily_allowance: "today's spending allowance", monthly_total: 'the C$500 monthly Office budget' };

export function readSpendDecision(body: unknown): SpendDecision {
  const r = obj(body);
  if (r['allowed'] === true) return { allowed: true, waiting: false, detail: 'Within your spending allowance.' };
  const limit = LIMIT_WORDS[String(r['reason'])];
  if (!limit) return { allowed: false, waiting: false, detail: r['reason'] === 'already_reserved' ? 'This exact attempt was already counted, so it was not sent again.' : 'The spending record could not confirm this build, so nothing was sent.' };
  if (r['never_fits'] === true) return { allowed: false, waiting: false, detail: `This one job costs more than ${limit} allows. John: it needs your OK for a bigger amount. Nothing was sent.` };
  return { allowed: false, waiting: true, detail: `Waiting for money: this would go past ${limit}. It can go ahead after ${when(r['resumes_at'])}, or sooner if other work costs less than expected. No approval is needed.`, ...(typeof r['resumes_at'] === 'string' ? { resumesAt: r['resumes_at'] } : {}) };
}

export function buildSpendWith(rpc: Rpc): BuildSpend {
  // Bookkeeping after the decision is best effort: a miss keeps the full reservation, never frees money by mistake.
  const note = async (token: string, name: string, args: Record<string, unknown>) => { await rpc(token, name, args).catch(() => undefined); };
  return {
    async reserve(token, builder, ref) {
      const r = await rpc(token, 'canx_reserve_build', { _cents: BUILD_RESERVE_CENTS[builder], _worker: builder === 'claude' ? 'Claude' : 'Codex', _ref: ref }).catch(() => null);
      return r?.ok ? readSpendDecision(r.body) : { allowed: false, waiting: false, detail: 'The Office spending record could not be reached, so nothing was sent.' };
    },
    begin: async (token, ref) => { const r = await rpc(token, 'canx_begin_build', { _ref: ref }).catch(() => null); return r?.ok === true && r.body === true; },
    attach: (token, ref, runId) => note(token, 'canx_attach_build', { _ref: ref, _run: runId }),
    release: (token, ref) => note(token, 'canx_release_build', { _ref: ref }),
    settle: (token, runId, outcome) => note(token, 'canx_settle_build', { _run: runId, _outcome: outcome }),
  };
}

/** The fixed builder workflow names one small job "Spend record: US$1.15". Read only by the server worker, after it has checked the run. */
export function usdFromJobs(body: unknown): number | null {
  const jobs = obj(body)['jobs'];
  if (!Array.isArray(jobs)) return null;
  for (const job of jobs) {
    const usd = /^Spend record: US\$(\d{1,4}\.\d{2,4})$/.exec(String(obj(job)['name'] ?? ''))?.[1];
    if (usd) return Number(usd);
  }
  return null;
}

/** Costs this ledger cannot see. Said out loud so the total is never mistaken for the whole bill. */
export const NOT_TRACKED = 'Not counted here: GitHub merge-robot reviews, Lovable credits, hosting, database and subscriptions. Codex build costs are estimates.';

/** One plain-language line for Elsie and the other assistants. */
export function spendStatusText(body: unknown): string {
  const s = obj(body);
  if (s['ok'] !== true) return 'Spending status: unavailable. Do not guess any amount.';
  const day = obj(s['day']), month = obj(s['month']), ai = obj(s['ai_month']);
  return [
    `Spending status (Canadian dollars, read now): today ${cad(num(day['spent']))} spent, ${cad(num(day['committed']))} committed, ${cad(num(day['left']))} left of ${cad(num(day['limit']))}; resets ${when(day['resets_at'])}.`,
    `This month ${cad(num(month['spent']))} spent, ${cad(num(month['committed']))} committed, ${cad(num(month['left']))} left of ${cad(num(month['limit']))}; rough projection ${cad(num(month['projected']))}.`,
    `AI calls ${cad(num(ai['used']))} of ${cad(num(ai['limit']))}. Builds waiting: ${num(s['waiting_builds'])} (about ${cad(num(s['waiting_builds']) * BUILD_RESERVE_CENTS.claude)}).`,
    `${cad(num(s['estimated_not_actual']))} of the month is estimated, not billed. ${NOT_TRACKED}`,
  ].join(' ');
}

/** Why the next build cannot start yet, or null when it fits or the record is unreadable (the reservation still decides). */
export function roomShortage(body: unknown, builder: 'claude' | 'codex'): string | null {
  const s = obj(body);
  if (s['ok'] !== true) return null;
  for (const [name, words] of [['month', 'this month'], ['day', 'today']] as const) {
    const limit = obj(s[name]);
    if (num(limit['left']) < BUILD_RESERVE_CENTS[builder]) return `waiting for money: ${cad(num(limit['left']))} left ${words}. It starts by itself after ${when(limit['resets_at'])}, or sooner if other work costs less.`;
  }
  return null;
}

export function officeRpc(config: BackendConfig | null, fetcher: typeof fetch = (i, n) => fetch(i, n)): Rpc {
  return async (token, name, args) => {
    if (!config) return { ok: false, body: null };
    const { restRequest } = await import('./canx-backend.server');
    const r = await restRequest(config, token, `rpc/${name}`, { method: 'POST', body: JSON.stringify(args) }, fetcher);
    return { ok: r.ok, body: r.ok ? r.body : null };
  };
}
export async function liveBuildSpend(): Promise<BuildSpend> {
  const { readBackendConfig } = await import('./canx-backend.server');
  return buildSpendWith(officeRpc(readBackendConfig()));
}
