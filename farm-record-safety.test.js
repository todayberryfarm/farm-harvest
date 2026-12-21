const assert=require('assert/strict'),{createArrayGuard,mergeMissing}=require('./farm-record-safety.js');
(async()=>{
 const a={id:'a',amount:1},b={id:'b',amount:2};let raw=JSON.stringify([a,b]),backups=[],writes=0,fail=false,race=false,drop=false;
 const check=x=>Number.isFinite(x.amount);
 const g=createArrayGuard({validate:check,read:async()=>raw,backup:async h=>{if(fail)throw Error('backup failed');backups.push(h);if(race)raw=JSON.stringify([a,{...b,amount:9}]);},write:async x=>{writes++;raw=x;if(drop)throw Error('connection lost');}});
 assert.equal((await g.load()).ok,true);assert.equal((await g.save([a])).ok,false);assert.equal(writes,0);
 fail=true;assert.equal((await g.save([{...a,amount:3},b])).ok,false);assert.equal(writes,0);assert.equal(raw,JSON.stringify([a,b]));
 fail=false;await g.load();race=true;assert.equal((await g.save([{...a,amount:3},b])).ok,false);assert.equal(writes,0);
 race=false;raw=JSON.stringify([a,b]);await g.load();drop=true;assert.equal((await g.save([{...a,amount:3},b])).ok,true);assert.equal(writes,1);
 assert.deepEqual(backups.at(-1).changes[0].before,a);drop=false;
 assert.equal((await g.save([{...a,amount:3}],'delete')).ok,true);assert.equal(backups.at(-1).changes[0].before.id,'b');
 assert.equal(g.ready(),true);assert.equal((await g.save([],'restore')).ok,false);
 assert.deepEqual(mergeMissing([a],[{...a,amount:5},b],check),{rows:[a,b],added:1,skipped:1});
 assert.throws(()=>mergeMissing([a],[b,b],check));
 raw=JSON.stringify([{id:'a',amount:'x'}]);assert.equal((await g.load()).ok,false);
 console.log('PASS: invalid/empty delete protection, pre-change backup required, stale preflight blocked, network response loss recovered by readback, single deletion history, merge-only restore, duplicate IDs rejected.');
})().catch(e=>{console.error(e);process.exitCode=1;});
