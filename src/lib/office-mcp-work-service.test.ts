import {describe,it,expect,vi} from 'vitest';
import {officeMcpWorkWith} from './office-mcp-work-service';
import {validWorkArguments} from './office-mcp-work';
import {WORK_FAILURE_CODES} from './office-work-diagnostic';
const config={url:'https://example.supabase.co',key:'public'};
describe('Office work service',()=>{
 it.each(WORK_FAILURE_CODES)('preserves safe bridge code %s without a build retry',async(code)=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({code,error:'private upstream detail'},{status:403}));
  expect(await officeMcpWorkWith({...config,fetch:f},'token','check_office_builds',{builder:'codex'})).toMatchObject({ok:false,bridgeCode:code,bridgeReason:'Unclassified bridge response'});
  expect(f).toHaveBeenCalledTimes(2);
 });
 it('withholds unknown bridge codes and raw errors',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({code:'Bearer private-token',error:'private upstream detail'},{status:403}));
  const result=await officeMcpWorkWith({...config,fetch:f},'token','check_office_builds',{builder:'claude'});
  expect(result).toMatchObject({bridgeCode:undefined,bridgeReason:'Unclassified bridge response'});
  expect(JSON.stringify(result)).not.toContain('private');
 });
 it('recovers a transient status-only outage without starting a build',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(new Response('upstream unavailable',{status:503})).mockResolvedValueOnce(Response.json({ok:true,runs:[]}));
  expect(await officeMcpWorkWith({...config,fetch:f},'token','check_office_builds',{builder:'codex'})).toMatchObject({ok:true,runs:[]});
  expect(f).toHaveBeenCalledTimes(3);
  expect(JSON.parse(f.mock.calls[1]![1].body)).toEqual({action:'status',builder:'codex'});
  expect(f.mock.calls[1]![1].body).toBe(f.mock.calls[2]![1].body);
 });
 it('does not replay a submission during a 503',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(new Response('private infrastructure body',{status:503}));
  const result=await officeMcpWorkWith({...config,fetch:f},'token','submit_office_build',{requestId:'00000000-0000-4000-8000-000000000001',request:'Fix the Office dashboard label'});
  expect(result).toMatchObject({ok:false,bridgeReason:'Published Office work service unavailable',bridgeAttempts:1,status:503});
  expect(JSON.stringify(result)).not.toContain('private infrastructure body');expect(f).toHaveBeenCalledTimes(2);
 });
 it('bounds outage recovery to two status checks',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(new Response('',{status:503})).mockResolvedValueOnce(new Response('',{status:504}));
  expect(await officeMcpWorkWith({...config,fetch:f},'token','check_office_builds',{builder:'claude'})).toMatchObject({ok:false,bridgeAttempts:2,status:504});expect(f).toHaveBeenCalledTimes(3);
 });
 it('does not retry ambiguous network failures for a submitted job',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockRejectedValueOnce(Error('private network detail'));
  const result=await officeMcpWorkWith({...config,fetch:f},'token','submit_office_build',{requestId:'00000000-0000-4000-8000-000000000001',request:'Fix the Office dashboard label'});
  expect(result).toMatchObject({ok:false,bridgeAttempts:1,code:'office_build_bridge_network'});expect(JSON.stringify(result)).not.toContain('private network detail');expect(f).toHaveBeenCalledTimes(2);
 });
 it('metadata approval cannot read private records or invoke a build',async()=>{const f=vi.fn(async()=>Response.json(false));await expect(officeMcpWorkWith({...config,fetch:f},'token','submit_office_build',{})).rejects.toThrow('working grant');expect(f).toHaveBeenCalledTimes(1);});
 it('uses fixed owner-scoped RPC and bounded paging',async()=>{const f=vi.fn(async(_url:RequestInfo|URL,_init?:RequestInit)=>Response.json(true));await officeMcpWorkWith({...config,fetch:f},'token','read_office_records',{collection:'office_notes'});expect(f.mock.calls[1]?.[0]).toBe('https://example.supabase.co/rest/v1/rpc/canx_office_records');});
 it('never signs another owner path',async()=>{const f=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({records:[{data:{owner_id:'owner',object_path:'foreign/original'}}]}));await expect(officeMcpWorkWith({...config,serviceKey:'private',fetch:f},'token','open_office_file',{id:'file'})).rejects.toThrow();expect(f).toHaveBeenCalledTimes(2);});
 it('rejects arbitrary tables, hidden token fields and invalid request ids',()=>{expect(validWorkArguments('read_office_records',{collection:'user_roles'})).toBe(false);expect(validWorkArguments('read_office_records',{collection:'office_notes',accessToken:'secret'})).toBe(false);expect(validWorkArguments('submit_office_build',{requestId:'not-uuid',request:'Build a button'})).toBe(false);});
});
