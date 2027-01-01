import {describe,it,expect} from 'vitest';
import {resourceOverview,workerBottlenecks,type CapacityReading} from './elsie-resource-monitor';
const opts={now:100000,maxAgeMs:10000,stallAfterMs:5000,queueWarningMs:10000};
const base:CapacityReading={provider:'lovable',observedAt:99000,confidence:'verified',unit:'CREDITS',limit:100,used:70,reserved:20};
describe('provider-neutral resource evidence',()=>{
 it('includes reservations and reports the greatest threshold crossed without converting credits to currency',()=>{const rows=resourceOverview([base],opts);expect(rows[0]).toMatchObject({confidence:'verified',state:'near-limit',unit:'CREDITS',available:10,usedPercent:90,threshold:90});expect(rows).toHaveLength(5);expect(rows.find(x=>x.provider==='claude')?.state).toBe('unavailable');});
 it('does not treat a projection as verified capacity',()=>{expect(resourceOverview([{...base,confidence:'estimated'}],opts)[0]).toMatchObject({state:'estimated',confidence:'estimated'});});
 it('does not assume stale, future, conflicting, or malformed balances are usable',()=>{for(const readings of [[{...base,observedAt:0}],[{...base,observedAt:100001}],[base,base],[{...base,used:-1}],[{...base,limit:NaN}]])expect(resourceOverview(readings,opts)[0]).toMatchObject({state:'unavailable',confidence:'unavailable'});});
 it('isolates an exhausted provider from an independent fresh provider',()=>{const rows=resourceOverview([{...base,used:100},{...base,provider:'claude',unit:'USD_CENTS',limit:200,used:10,reserved:20}],opts);expect(rows.find(x=>x.provider==='lovable')).toMatchObject({state:'exhausted',available:0,threshold:100});expect(rows.find(x=>x.provider==='claude')).toMatchObject({state:'available',available:170});});
 it('accepts configurable alert thresholds, not spending permissions',()=>{expect(resourceOverview([base],{...opts,thresholds:[60,85]} )[0]?.threshold).toBe(85);});
 it('flags a worker with stalled progress and reports queue age before a healthy worker',()=>{const rows=workerBottlenecks([{id:'a',provider:'codex',observedAt:99000,queued:2,oldestQueuedAt:80000,active:true,lastProgressAt:90000},{id:'b',provider:'claude',observedAt:99000,queued:0,active:true,lastProgressAt:99000}],opts);expect(rows[0]).toMatchObject({id:'a',reason:'progress overdue',queueAgeMs:20000});expect(rows[1]?.reason).toBe('none');});
 it('flags stale heartbeat rather than presenting a worker as idle',()=>{expect(workerBottlenecks([{id:'a',provider:'github',observedAt:0,queued:0,active:false}],opts)[0]?.reason).toBe('heartbeat missing or stale');});
});
