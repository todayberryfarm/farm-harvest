const assert=require('assert/strict'),vm=require('vm'),fs=require('fs');
const s=fs.readFileSync(__dirname+'/index.html','utf8');const a=s.indexOf('function createHarvestRowGuard'),b=s.indexOf('async function harvestV2Rpc',a);const ctx={};vm.createContext(ctx);vm.runInContext(s.slice(a,b),ctx);
(async()=>{
 const row={id:'test',date:'2026-12-21',amount:3,zone:'가상구역'};let snap={epoch:1,records:[{entry:row,revision:1}]},applies=0,backupFail=false,conflict=false,history=[];
 const g=ctx.createHarvestRowGuard(async(name,p)=>{if(name==='harvest_v2_list')return snap;applies++;if(conflict)throw Error('conflict');snap={epoch:snap.epoch+1,records:p.p_changes.filter(c=>c.op!=='delete').map(c=>({entry:c.entry,revision:snap.epoch+1}))};return snap;},()=>{},async h=>{if(backupFail)throw Error('backup refusal');history.push(h);});
 assert.equal((await g.load()).ok,true);assert.equal((await g.save([])).ok,false);
 backupFail=true;assert.equal((await g.save([{...row,amount:4}])).ok,false);assert.equal(applies,0);
 backupFail=false;await g.load();assert.equal((await g.save([{...row,amount:4}])).ok,true);assert.equal(history[0].changes[0].before.amount,3);
 conflict=true;assert.equal((await g.save([],'delete')).ok,false);assert.equal(g.canWrite(),false);
 conflict=false;await g.load();assert.equal((await g.save([],'delete')).ok,true);assert.equal(history.at(-1).changes[0].before.amount,4);
 assert.equal((await g.save([row],'restore')).ok,true);assert.equal(snap.records[0].entry.amount,3);
 console.log('PASS harvest row guard: pre-change backup failure blocks apply, original captured, concurrent-write conflict stops writes, delete + single restoration.');
})().catch(e=>{console.error(e);process.exit(1);});
