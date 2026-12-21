/* External backup: credentials kept only for the current page. No automatic authorization popup. */
(function(root){
'use strict';
const scopes='openid email https://www.googleapis.com/auth/drive.file',day=86400000;
function createDriveBackup(o){
 const clock=o.now||Date.now, request=o.fetch, storage=o.storage;
 let token=null, expires=0, account='', busy=false, failure='', lastAttempt=0;
 const email=()=>String(o.email()||'').trim().toLowerCase();
 const key=()=>o.namespace+':drive-success:'+email();
 function last(){try{const n=Number(storage.getItem(key()));return Number.isFinite(n)&&n>0?n:0;}catch{return 0;}}
 function active(){return !!token&&account===email()&&clock()<expires-30000;}
 function notify(){o.status({busy,active:active(),last:last(),failure,ready:o.ready()});}
 function clear(){token=null;expires=0;account='';}
 async function authorize(){
  const target=email();if(!target||!o.ready())throw Error('장부 로그인과 서버 확인이 필요해요.');
  const resp=await o.authorize({scope:scopes,login_hint:target});
  if(!resp?.access_token||!Number.isFinite(Number(resp.expires_in))||Number(resp.expires_in)<=30)throw Error('구글 드라이브 연결을 승인하지 않았어요.');
  const info=await request('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+resp.access_token}});
  if(!info.ok)throw Error('백업 계정을 확인하지 못했어요.');
  const profile=await info.json();
  if(profile.email_verified!==true||String(profile.email||'').toLowerCase()!==target||email()!==target)throw Error('장부와 동일한 구글 계정으로만 백업할 수 있어요.');
  token=resp.access_token;expires=clock()+Number(resp.expires_in)*1000;account=target;
 }
 async function run(manual=false){
  if(busy||!o.ready()||!email())return false;
  if(!manual&&(!active()||clock()-last()<day||(lastAttempt&&clock()-lastAttempt<300000))){notify();return false;}
  const target=email();busy=true;failure='';lastAttempt=clock();notify();
  try{
   if(!active()){
    if(!manual)return false;
    await authorize();
   }
   const payload=await o.payload();
   if(!payload||!active()||email()!==target||!o.ready())throw Error('서버 자료 확인에 실패했어요.');
   const json=JSON.stringify(payload,null,2),name=o.filename(),boundary='farm_backup_'+Math.random().toString(36).slice(2)+'_'+clock();
   const body='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify({name,mimeType:'application/json'})+'\r\n--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+json+'\r\n--'+boundary+'--\r\n';
   const result=await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'multipart/related; boundary='+boundary},body});
   if(result.status===401||result.status===403)clear();
   if(!result.ok)throw Error('구글 드라이브 저장에 실패했어요 ('+result.status+').');
   const data=await result.json();
   if(!data?.id||data.name!==name||String(data.size)!==String(new TextEncoder().encode(json).length))throw Error('드라이브 백업 파일의 저장 결과를 확인하지 못했어요.');
   if(email()!==target)throw Error('계정이 바뀌었어요. 백업 상태를 다시 확인하세요.');
   try{storage.setItem(key(),String(clock()));}catch{throw Error('파일은 업로드됐지만 이 기기의 백업 시간 기록에 실패했어요. 드라이브에서 확인하세요.');}
   return true;
  }catch(e){failure=String(e.message||'백업 확인 실패');return false;}
  finally{busy=false;notify();}
 }
 function disconnect(){clear();failure='';notify();}
 return {run,disconnect,refresh:notify,getState:()=>({busy,active:active(),last:last(),failure})};
}
function mount(o){
 const btn=document.getElementById(o.buttonId),status=document.getElementById(o.statusId);
 if(!btn||!status)return null;
 const c=createDriveBackup({...o,fetch:root.fetch.bind(root),storage:root.localStorage,
  authorize:({scope,login_hint})=>new Promise((resolve,reject)=>{
   if(!root.google?.accounts?.oauth2)return reject(Error('구글 로그인 모듈 준비 중이에요. 잠시 후 다시 시도하세요.'));
   let done=false;const finish=(err,val)=>{if(done)return;done=true;clearTimeout(timeout);err?reject(err):resolve(val);};
   const timeout=setTimeout(()=>finish(Error('구글 연결 시간을 초과했어요. 다시 시도하세요.')),120000);
   try{const client=root.google.accounts.oauth2.initTokenClient({client_id:o.clientId,scope,login_hint,callback:r=>r?.error?finish(Error('구글 연결을 승인하지 않았어요.')):finish(null,r),error_callback:()=>finish(Error('구글 연결 창이 닫혔거나 차단됐어요.'))});client.requestAccessToken({prompt:''});}catch(e){finish(e);}
  }),
  status:s=>{btn.disabled=s.busy||!s.ready;btn.textContent=s.busy?'백업 확인 중…':'구글 드라이브 지금 백업';status.textContent=(s.last?'마지막 확인된 백업 (이 기기): '+new Date(s.last).toLocaleString('ko-KR'):'이 기기에서 확인된 드라이브 백업 없음')+' · '+(s.failure?'⚠️ '+s.failure:s.active?'연결 중 · 앱을 열어둔 동안 하루 1회 확인':'백업하려면 버튼을 눌러 구글 계정을 승인하세요.');}
 });
 btn.addEventListener('click',()=>c.run(true));
 if(o.disconnectId)document.getElementById(o.disconnectId)?.addEventListener('click',()=>c.disconnect());
 setInterval(()=>c.refresh(),1000);
 setInterval(()=>c.run(false),60000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){c.refresh();c.run(false);}});
 c.refresh();return c;
}
const api={createDriveBackup,mount};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.FarmDriveBackup=api;
})(typeof globalThis!=='undefined'?globalThis:this);
