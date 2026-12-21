'use strict';
const assert=require('assert/strict'),{createDriveBackup}=require('./farm-drive-backup.js');
(async()=>{
 let now=1_800_000_000_000, account='test@example.com', driveAccount=account, ready=true, mode='ok', actions=[],data=new Map(),payloadFails=false,authCalls=0,body;
 const key='demo:drive-success:'+account;
 const c=createDriveBackup({namespace:'demo',now:()=>now,email:()=>account,ready:()=>ready,storage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)},status:()=>{},filename:()=>'backup.json',payload:async()=>{if(payloadFails)throw Error('read failed');return {records:[{id:'fake',text:'딸기'}]};},authorize:async()=>{authCalls++;return {access_token:'fake-token',expires_in:172800};},fetch:async(url,opt)=>{
  actions.push(url);if(url.includes('userinfo'))return {ok:true,json:async()=>({email:driveAccount,email_verified:true})};
  body=opt.body;const json=JSON.stringify({records:[{id:'fake',text:'딸기'}]},null,2);
  return {ok:mode!=='httpfail',status:mode==='httpfail'?403:200,json:async()=>({id:'fake-file',name:'backup.json',size:mode==='sizefail'?0:new TextEncoder().encode(json).length})};
 }});
 assert.equal(await c.run(false),false);assert.equal(authCalls,0);
 driveAccount='other@example.com';assert.equal(await c.run(true),false);assert.equal(actions.length,1);assert.equal(data.has(key),false);
 driveAccount=account;assert.equal(await c.run(true),true);assert.equal(c.getState().last,now);assert.match(body,/딸기/);assert.equal(authCalls,2);
 assert.equal(await c.run(false),false);
 now+=86400001;assert.equal(await c.run(false),true);assert.equal(authCalls,2);
 mode='sizefail';now+=1000;const last=c.getState().last;assert.equal(await c.run(true),false);assert.equal(c.getState().last,last);
 mode='httpfail';assert.equal(await c.run(true),false);assert.equal(c.getState().active,false);assert.equal(c.getState().last,last);
 mode='ok';payloadFails=true;assert.equal(await c.run(true),false);assert.equal(c.getState().last,last);
 payloadFails=false;ready=false;assert.equal(await c.run(true),false);ready=true;
 account='another@example.com';assert.equal(await c.run(false),false);assert.equal(c.getState().last,0);c.disconnect();assert.equal(c.getState().active,false);
 console.log('PASS Drive: explicit consent, account match, no upload on wrong account, verified byte count, 24h due check, failures never mark success, account isolation, expired/invalid access and disconnection.');
})().catch(e=>{console.error(e);process.exitCode=1;});
