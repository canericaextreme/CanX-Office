/** Scheduled, bounded worker tick. Durable decisions come from transactional RPCs.
 * Never authenticates as the owner, retries dispatch, or merges/publishes candidates.
 */
import { officeBuildProtectedCategory, looksLikeOfficeCodeChange } from './codex-task-handoff';
export const WORKER_REPO = 'canericaextreme/CanX-Office';
const workflow = { codex: 'canx-codex.yml', claude: 'canx-claude.yml' } as const;
type Builder = keyof typeof workflow;
export interface WorkerTransport {
 rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>;
 github: (path: string, init?: RequestInit) => Promise<Response>;
 enabled: boolean;
}
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const builder = (v: unknown): v is Builder => v === 'codex' || v === 'claude';
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v)>0;
export type WorkerResult = { state: 'disabled'|'blocked'|'waiting'|'submitted'|'uncertain'|'reconciled'; reason: string; jobId?: string; builder?: Builder };

export async function runPersistentWorkerTick(deps: WorkerTransport): Promise<WorkerResult[]> {
 if (deps.enabled !== true) return [{state:'disabled',reason:'Worker disabled'}];
 const results: WorkerResult[] = [];
 const unavailable = new Set<Builder>();
 // Reconcile first, even for an expired/stopped grant: receipts are read-only
 // provider operations, not permission to dispatch another task.
 const pending = await deps.rpc('elsie_worker_pending',{});
 if (!Array.isArray(pending) || pending.length>2) return [{state:'blocked',reason:'Unreadable pending receipts'}];
 // Validate the entire shared receipt list before processing any provider.
 const receipts = pending.map(object);
 if (receipts.some(p=>!uuid(p['jobId'])||!builder(p['builder']))) return [{state:'blocked',reason:'Invalid pending receipt'}];
 for (const p of receipts) {
  const b=p['builder'] as Builder;
  const jobId=p['jobId'] as string;
  // An unresolved receipt fences only its own builder. Shared ledger errors still fail closed.
  const block=(reason:string,state:WorkerResult['state']='blocked')=>{unavailable.add(b);results.push({state,reason,jobId,builder:b});};
  if (p['state'] !== 'submitted' || !positive(p['runId'])) {
   block('Committed attempt has no confirmed run. Never redispatch.','uncertain');
   continue;
  }
  let run:Record<string,unknown>;
  try {
   const response=await deps.github(`/actions/runs/${p['runId']}`);
   if (!response.ok) {block('Run reconciliation unavailable');continue;}
   run=object(await response.json());
  } catch {block('Run reconciliation unavailable');continue;}
  if (run['id']!==p['runId'] || run['path']!==`.github/workflows/${workflow[b]}` || run['event']!=='workflow_dispatch'
   || object(run['repository'])['full_name']!==WORKER_REPO || run['head_branch']!=='main')
   {block('Run identity mismatch');continue;}
  if (run['status']!=='completed') {block('Recorded build remains active','waiting');continue;}
  const outcome=run['conclusion'];
  if (typeof outcome!=='string' || !['success','failure','cancelled','timed_out','action_required','startup_failure','stale','skipped'].includes(outcome))
   {block('Unknown terminal outcome');continue;}
  await deps.rpc('elsie_worker_reconcile',{_job:p['jobId'],_run:p['runId'],_outcome:outcome});
  results.push({state:'reconciled',reason:`Build ${outcome}; release remains gated`,jobId,builder:b});
 }
 for (const b of ['codex','claude'] as const) {
  if (unavailable.has(b)) continue;
  // A provider with no enforceable cost bound must not acquire a lease or starve the other provider.
  if (b==='codex') {results.push({state:'blocked',reason:'Codex enforced cost ceiling unavailable',builder:b});continue;}
  const claim=object(await deps.rpc('elsie_worker_claim',{_builder:b}));
  if (claim['state']!=='leased') {
   results.push({state:claim['state']==='waiting'?'waiting':'blocked',reason:typeof claim['reason']==='string'?claim['reason']:'Claim unavailable',builder:b});
   continue;
  }
  const jobId=claim['jobId'], leaseId=claim['leaseId'], request=claim['request'], cost=claim['upperBoundCents'];
  if (!uuid(jobId)||!uuid(leaseId)||claim['builder']!==b||typeof request!=='string'||request.length<10||request.length>6000
   || !positive(cost)||!looksLikeOfficeCodeChange(request)||officeBuildProtectedCategory(request))
   return [...results,{state:'blocked',reason:'Invalid or protected claim; no dispatch',builder:b}];
  if (cost<10 || cost>1000) return [...results,{state:'blocked',reason:'Claude upper bound outside enforced range',jobId,builder:b}];
  // Check all live builder runs; never infer idle from only the latest page.
  let idle=true;
  for (let page=1;page<=10;page++) {
   let runs:unknown;
   try {
    const response=await deps.github(`/actions/workflows/${workflow[b]}/runs?per_page=100&page=${page}`);
    if (!response.ok) return [...results,{state:'blocked',reason:'Builder availability unavailable',jobId,builder:b}];
    runs=object(await response.json())['workflow_runs'];
   } catch {return [...results,{state:'blocked',reason:'Builder availability unavailable',jobId,builder:b}];}
   if (!Array.isArray(runs)) return [...results,{state:'blocked',reason:'Builder run list invalid',jobId,builder:b}];
   if (runs.some(r=>object(r)['status']!=='completed')) {idle=false;break;}
   if (runs.length<100) break;
   if (page===10) return [...results,{state:'blocked',reason:'Builder history incomplete',jobId,builder:b}];
  }
  if (!idle) {results.push({state:'waiting',reason:'Builder already active',jobId,builder:b});continue;}
  // The DB rechecks revocation, expiry, version and lease, then persists the
  // attempted state BEFORE the single irreversible outbound submission.
  if (await deps.rpc('elsie_worker_begin',{_job:jobId,_lease:leaseId})!==true) {
   results.push({state:'blocked',reason:'Dispatch admission revoked',jobId,builder:b});continue;
  }
  let runId:number|null=null;
  try {
   const sent=await deps.github(`/actions/workflows/${workflow[b]}/dispatches`,{method:'POST',body:JSON.stringify({ref:'main',inputs:{request,max_budget_usd:String(cost/100)}})});
   if (sent.ok) {const body=object(await sent.json());if(positive(body['workflow_run_id'])) runId=body['workflow_run_id'];}
  } catch { /* A timeout or empty accepted response is uncertain, never retried. */ }
  await deps.rpc('elsie_worker_receipt',{_job:jobId,_run:runId});
  results.push({state:runId===null?'uncertain':'submitted',reason:runId===null?'Dispatch uncertain. Reservation and builder slot retained.':'Exact run recorded; candidate is not live',jobId,builder:b});
 }
 return results;
}
