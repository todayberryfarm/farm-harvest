/* Guard existing array storage, no schema change. A REST preflight is not atomic cross-device CAS. */
(function(root){
'use strict';
function validRows(rows,validate){
 return Array.isArray(rows)&&rows.every(x=>x&&typeof x.id==='string'&&x.id.length>0&&validate(x))&&new Set(rows.map(x=>x.id)).size===rows.length;
}
function mergeMissing(current,incoming,validate){
 if(!validRows(current,validate)||!validRows(incoming,validate))throw Error('백업 자료의 형식 또는 아이디가 올바르지 않아요.');
 const ids=new Set(current.map(x=>x.id)),add=incoming.filter(x=>!ids.has(x.id));
 return {rows:[...current,...add],added:add.length,skipped:incoming.length-add.length};
}
function createArrayGuard(o){
 let expected,ready=false,busy=false;
 const valid=rows=>validRows(rows,o.validate);
 function parse(raw){const rows=raw===null?[]:JSON.parse(raw);if(!valid(rows))throw Error('서버 기록 형식 오류');return rows;}
 function match(a,b){return a===b;}
 function fail(s){ready=false;return {ok:false,message:s};}
 function init(raw){try{const rows=parse(raw);expected=raw;ready=true;return {ok:true,rows};}catch(e){return fail(e.message);}}
 async function load(){if(busy)return {ok:false,message:'저장 중이에요.'};ready=false;try{return init(await o.read());}catch(e){return fail('기존 기록을 읽지 못해 저장을 차단했어요.');}}
 async function save(rows,mode='normal'){
  if(!ready||busy)return {ok:false,message:'다른 작업 중이거나 최신 기록 확인이 필요해요.'};
  if(!valid(rows))return {ok:false,message:'기록 형식을 확인해 주세요.'};
  const next=JSON.stringify(rows),before=expected,old=parse(before),fresh=new Map(rows.map(r=>[r.id,r])),previous=new Map(old.map(r=>[r.id,r]));
  if(!['normal','delete','restore'].includes(mode)||mode==='normal'&&old.some(r=>!fresh.has(r.id))||mode==='delete'&&old.filter(r=>!fresh.has(r.id)).length!==1||mode==='restore'&&old.length&&!rows.length)return {ok:false,message:'예상치 못한 기록 삭제를 차단했어요.'};
  if(match(before,next))return {ok:true};
  const changes=old.filter(r=>!fresh.has(r.id)||JSON.stringify(r)!==JSON.stringify(fresh.get(r.id))).map(r=>({before:r,after:fresh.get(r.id)||null}));
  busy=true;
  try{
   if(!match(await o.read(),before))return fail('다른 기기에서 기록이 바뀌었어요. 다시 불러와 주세요.');
   if(changes.length){await o.backup({schema:'farm-record-history-v1',savedAt:new Date().toISOString(),mode,changes});}
   if(!match(await o.read(),before))return fail('백업 도중 다른 기기에서 기록을 변경했어요. 다시 불러와 주세요.');
   // The optional transaction RPC must check the same expected value atomically.
   let error;try{await o.write(next,before);}catch(e){error=e;}
   const stored=await o.read();
   if(!match(stored,next))return fail(error?.message||'서버 저장 결과가 일치하지 않아요. 다시 불러오세요.');
   expected=next;return {ok:true};
  }catch(e){return fail('원본 보호를 위해 저장을 중지했어요. '+(e.message||'서버 확인 실패'));}
  finally{busy=false;}
 }
 return {load,init,save,valid,ready:()=>ready&&!busy};
}
function download(payload,name){
 const u=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'})),a=document.createElement('a');
 a.href=u;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),60000);
}
async function setupHistory({container,load,restore,validate,label,confirmChange}){
 if(!container)return;
 const rows=await load();
 container.replaceChildren();
 if(!rows.length){container.textContent='저장된 수정·삭제 이력이 없어요.';return;}
 for(const row of rows){
  if(row?.schema!=='farm-record-history-v1'||!Array.isArray(row.changes))continue;
  for(const change of row.changes){
   const record=change.before;if(!record||!validate(record))continue;
   const section=document.createElement('div'),description=document.createElement('p'),button=document.createElement('button');
   description.textContent=new Date(row.savedAt).toLocaleString('ko-KR')+' · '+label(record);
   button.type='button';button.textContent='이 기록 복구';button.className='backup-now-btn';
   button.addEventListener('click',async()=>{if(!confirmChange(record))return;button.disabled=true;try{await restore(record);}finally{button.disabled=false;}});
   section.append(description,button);container.append(section);
  }
 }
}
const api={validRows,mergeMissing,createArrayGuard,download,setupHistory};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.FarmRecordSafety=api;
})(typeof globalThis!=='undefined'?globalThis:this);
