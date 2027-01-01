/** One bounded recovery attempt for read-only build status. Never replay a write
 * or change routing, credentials, grants, spending, or the request identifier.
 */
export async function fetchOfficeWorkBridge(fetcher:typeof fetch,token:string,data:Record<string,unknown>,toolName:string) {
 const statusOnly=toolName==='check_office_builds'&&data['action']==='status';
 const maxAttempts=statusOnly?2:1;
 const body=JSON.stringify(data);
 for(let attempt=1;attempt<=maxAttempts;attempt++){
  let response:Response;
  try {
   response=await fetcher('https://canx-office.lovable.app/api/office-work',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body,redirect:'manual',signal:AbortSignal.timeout(statusOnly?20000:55000)});
  } catch {
   if(attempt===maxAttempts)return {response:null,attempts:attempt};
   await new Promise(resolve=>setTimeout(resolve,400));
   continue;
  }
  if(attempt<maxAttempts&&[502,503,504].includes(response.status)){
   // Discard the transient response; never expose infrastructure error bodies.
   void response.body?.cancel().catch(()=>{});
   await new Promise(resolve=>setTimeout(resolve,400));
   continue;
  }
  return {response,attempts:attempt};
 }
 return {response:null,attempts:maxAttempts};
}
