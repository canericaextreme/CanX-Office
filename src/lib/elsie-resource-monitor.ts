/** Portable, read-only telemetry policy for the held worker candidate.
 * Provider adapters must supply evidence; this module never fetches, reserves,
 * authorizes spending, switches workers, or dispatches a job.
 */
export const OFFICE_RESOURCES = ['lovable','codex','claude','github','supabase'] as const;
export type ResourceId = typeof OFFICE_RESOURCES[number];
export type ResourceUnit = 'USD_CENTS'|'CAD_CENTS'|'CREDITS'|'MINUTES'|'COUNT';
export type Confidence = 'verified'|'estimated'|'unavailable';
export interface CapacityReading {
 provider:ResourceId; observedAt:number; confidence:Confidence; unit:ResourceUnit;
 limit:number; used:number; reserved:number;
}
export interface WorkerHeartbeat {
 id:string; provider:ResourceId; observedAt:number; queued:number;
 oldestQueuedAt?:number; active:boolean; lastProgressAt?:number; blocker?:string;
}
export interface MonitorOptions {
 now:number; maxAgeMs:number; stallAfterMs:number; queueWarningMs:number;
 thresholds?:readonly number[];
}
export type ResourceStatus = {
 provider:ResourceId; confidence:Confidence; observedAt?:number; unit?:ResourceUnit;
 available?:number; usedPercent?:number; threshold?:number;
 state:'unavailable'|'estimated'|'available'|'near-limit'|'exhausted';
 recommendation:string;
};
const units:readonly ResourceUnit[]=['USD_CENTS','CAD_CENTS','CREDITS','MINUTES','COUNT'];
const validNumber=(n:number)=>Number.isFinite(n)&&n>=0;
const fresh=(at:number,options:MonitorOptions)=>Number.isFinite(at)&&at<=options.now&&options.now-at<=options.maxAgeMs;
const defaultThresholds=[50,75,90,100] as const;
export function resourceOverview(readings:readonly CapacityReading[],options:MonitorOptions):ResourceStatus[] {
 const thresholds=(options.thresholds??defaultThresholds).filter(n=>Number.isFinite(n)&&n>0&&n<=100);
 return OFFICE_RESOURCES.map(provider=>{
  const matches=readings.filter(r=>r.provider===provider);
  // Conflicting readings, stale timestamps and unknown units do not become available credit.
  const r=matches.length===1?matches[0]:undefined;
  if(!r||!fresh(r.observedAt,options)||!units.includes(r.unit)||!validNumber(r.limit)||!validNumber(r.used)||!validNumber(r.reserved)||(r.confidence!=='verified'&&r.confidence!=='estimated'))
   return {provider,confidence:'unavailable',state:'unavailable',recommendation:'Refresh provider evidence; other eligible work may continue.'};
  const consumed=r.used+r.reserved;
  if(!Number.isFinite(consumed))return {provider,confidence:'unavailable',state:'unavailable',recommendation:'Refresh invalid provider evidence.'};
  const available=Math.max(0,r.limit-consumed);
  const usedPercent=r.limit===0?100:100*(consumed/r.limit);
  const reached=thresholds.filter(n=>usedPercent>=n);
  const threshold=reached.length?Math.max(...reached):undefined;
  const state=r.confidence==='estimated'?'estimated':available===0?'exhausted':threshold!==undefined?'near-limit':'available';
  const recommendation=r.confidence==='estimated'?'Estimate only; verify before any capacity decision.':available===0?'Checkpoint affected work; notify owner; do not start work requiring this resource.':threshold!==undefined?'Notify owner and forecast capacity before the next checkpoint.':'Capacity observed; existing authorization and reservation gates still apply.';
  return {provider,confidence:r.confidence,observedAt:r.observedAt,unit:r.unit,available,usedPercent,...(threshold===undefined?{}:{threshold}),state,recommendation};
 });
}
export function workerBottlenecks(workers:readonly WorkerHeartbeat[],options:MonitorOptions) {
 return workers.map(worker=>{
  const heartbeatFresh=fresh(worker.observedAt,options);
  const queueAgeMs=Number.isFinite(worker.oldestQueuedAt)&&worker.oldestQueuedAt!<=options.now?options.now-worker.oldestQueuedAt!:undefined;
  const progressAgeMs=Number.isFinite(worker.lastProgressAt)&&worker.lastProgressAt!<=options.now?options.now-worker.lastProgressAt!:undefined;
  const reason=!heartbeatFresh?'heartbeat missing or stale':worker.blocker?'reported blocker':worker.active&&(progressAgeMs===undefined||progressAgeMs>=options.stallAfterMs)?'progress overdue':worker.queued>0&&(queueAgeMs===undefined||queueAgeMs>=options.queueWarningMs)?'queue aging':'none';
  return {id:worker.id,provider:worker.provider,observedAt:worker.observedAt,heartbeatFresh,queueAgeMs,progressAgeMs,reason,blocker:worker.blocker};
 }).sort((a,b)=>Number(b.reason!=='none')-Number(a.reason!=='none')||(b.queueAgeMs??0)-(a.queueAgeMs??0));
}
