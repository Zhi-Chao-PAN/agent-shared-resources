import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {CliFixture} from './support/cli-fixture.mjs';

function scenario(name,fn){
  test(name,async t=>{
    const f=new CliFixture(name);
    t.after(()=>f.close());
    f.setup();
    f.native('qoder-cn','// personal notes\n{"theme":"autumn"}\n');
    f.run(['select','--client','qoder-cn','--mcp','alpha,beta','--skills','demo-skill']);
    fn(f);
  });
}

const scope=['--client','qoder-cn'];
const preview=(f,...args)=>f.run(['plan',...scope,...args]).json;
function refuse(f,args,reason) {
  const before=f.snapshot();
  const result=f.run(args,1);
  assert.match(result.error,reason);
  assert.deepEqual(f.snapshot(),before);
}

scenario('reviewed apply and scoped rollback',f=>{
  const fresh=f.snapshot(),plan=preview(f,'--paths','relative');
  assert.match(plan.planId,/^[0-9a-f]{64}$/);
  assert.equal(plan.operation,'apply');
  assert.equal(plan.changes,2);
  assert.equal(plan.entries.length,3);
  assert.equal(plan.planId,preview(f).planId);
  assert.deepEqual(f.snapshot(),fresh);
  assert.doesNotMatch(JSON.stringify(plan),/autumn|fixture-server|personal notes/);
  assert.equal(f.run(['apply',...scope,'--expect-plan',plan.planId]).json.changes,2);
  refuse(f,['apply',...scope,'--expect-plan',plan.planId],/changed/);
  const once=f.snapshot();
  const rollback=preview(f,'--operation','rollback','--resource','alpha');
  assert.equal(rollback.operation,'rollback');
  assert.deepEqual(rollback.entries.map(e=>[e.action,e.resource]),[['remove','alpha']]);
  assert.deepEqual(f.snapshot(),once);
  refuse(f,['rollback',...scope,'--expect-plan',rollback.planId],/changed/);
  f.run(['rollback',...scope,'--resource','alpha','--expect-plan',rollback.planId]);
  const native=fs.readFileSync(f.target(),'utf8');
  assert.match(native,/personal notes/);
  assert.match(native,/beta/);
  assert.doesNotMatch(native,/alpha/);
  assert.ok(fs.existsSync(f.skill()));
});

scenario('reject stale client, manifest, source and scope before publishing',f=>{
  const {planId}=preview(f);
  const write=['apply',...scope,'--expect-plan',planId];
  refuse(f,['apply','--expect-plan',planId],/changed/);
  refuse(f,['rollback',...scope,'--expect-plan',planId],/changed/);
  f.native('qoder-cn','// I changed my theme\n{"theme":"winter"}\n');
  refuse(f,write,/changed/);
  const afterClient=preview(f).planId;
  const config=f.config();config.servers.alpha.args=['v2'];f.writeConfig(config);
  refuse(f,['apply',...scope,'--expect-plan',afterClient],/changed/);
  const afterManifest=preview(f).planId;
  fs.appendFileSync(path.join(f.root,'fixtures/demo-skill/SKILL.md'),'Revision two.\n');
  refuse(f,['apply',...scope,'--expect-plan',afterManifest],/changed/);
  assert.ok(!fs.existsSync(f.stateFile));
  assert.ok(!fs.existsSync(f.skill()));
});

scenario('rollback reports all edited resources without revealing client data',f=>{
  f.run(['apply',...scope]);
  const original=preview(f,'--operation','rollback').planId;
  fs.appendFileSync(path.join(f.skill(),'SKILL.md'),'Unpublished edit.\n');
  const native=fs.readFileSync(f.target(),'utf8');
  f.native('qoder-cn',native.replaceAll('fixture-server-never-executed','changed-launcher'));
  const before=f.snapshot();
  const report=JSON.parse(f.run(['plan','--operation','rollback','--paths','relative',...scope],1).error);
  assert.equal(report.ok,false);
  assert.equal(report.changes,0);
  assert.equal(report.planId,undefined);
  assert.deepEqual(report.entries.filter(e=>e.action==='conflict').map(e=>e.resource).sort(),['alpha','beta','demo-skill']);
  assert.doesNotMatch(JSON.stringify(report),/changed-launcher|autumn|Unpublished edit/);
  assert.deepEqual(f.snapshot(),before);
  refuse(f,['rollback',...scope,'--expect-plan',original],/changed/);
});

scenario('refuse invalid review options without mutating a selection',f=>{
  for(const args of [
    ['plan','--operation','rollback'],['plan','--operation','recover'],
    ['apply','--operation','rollback'],['apply','--expect-plan',''],
    ['apply','--expect-plan','abcd'],['plan','--expect-plan','0'.repeat(64)],
    ['recover','--expect-plan','0'.repeat(64)],['doctor','--operation','apply'],
  ])refuse(f,args,/operation|expect-plan|requires/);
});

scenario('preserve non-ASCII skill trees, binary assets and empty directories',f=>{
  const source=path.join(f.root,'fixtures/demo-skill');
  const nested=path.join('中文 docs','dernière');
  const bytes=Buffer.from([0,255,128,10]);
  fs.mkdirSync(path.join(source,nested,'empty'),{recursive:true});
  fs.writeFileSync(path.join(source,nested,'data.bin'),bytes);
  const plan=preview(f);
  f.run(['apply',...scope,'--expect-plan',plan.planId]);
  assert.ok(fs.statSync(path.join(f.skill(),nested,'empty')).isDirectory());
  assert.deepEqual(fs.readFileSync(path.join(f.skill(),nested,'data.bin')),bytes);
  assert.equal(preview(f).changes,0);
  f.run(['rollback',...scope]);
  assert.ok(!fs.existsSync(f.skill()));
  assert.deepEqual(fs.readFileSync(path.join(source,nested,'data.bin')),bytes);
});
