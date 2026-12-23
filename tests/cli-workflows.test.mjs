import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parse as jsonc} from 'jsonc-parser';
import {CliFixture} from './support/cli-fixture.mjs';

function scenario(name,fn){test(name,async()=>{const f=new CliFixture(name);let error;try{await fn(f);}catch(e){error=e;throw e;}finally{await f.close(error);}});}
const text=file=>fs.readFileSync(file,'utf8');
const state=f=>JSON.parse(text(f.stateFile));

scenario('first-use-repeat-and-rollback',f=>{
  f.check('fresh home and manifest are empty',()=>assert.deepEqual(f.snapshot(),{manifest:null,homeFiles:{},lockExists:false}));
  f.setup();const initial=f.snapshot();f.run(['init'],1);
  f.check('repeated init does not overwrite selection',()=>assert.deepEqual(f.snapshot(),initial));
  f.run(['select','--client','qoder-cn','--skills','demo-skill','--mcp','alpha']);
  const selected=f.snapshot(),plan=f.run(['plan','--client','qoder-cn']);
  f.check('plan is read-only and includes both resources',()=>{assert.deepEqual(f.snapshot(),selected);assert.equal(plan.json.changes,2);});
  f.run(['apply','--client','qoder-cn']);f.run(['doctor','--client','qoder-cn']);
  const once=f.snapshot(),again=f.run(['apply','--client','qoder-cn']);
  f.check('repeat apply makes no changes',()=>{assert.equal(again.json.changes,0);assert.deepEqual(f.snapshot(),once);});
  const native=jsonc(text(f.target()));native.privateSetting='user-kept';
  f.native('qoder-cn','// private comment\n'+JSON.stringify(native,null,2)+'\n');
  f.run(['rollback','--client','qoder-cn']);
  const rolled=f.snapshot();f.run(['rollback','--client','qoder-cn']);
  f.check('rollback removes owned resources and preserves private fields/comments',()=>{
    assert.equal(jsonc(text(f.target())).privateSetting,'user-kept');assert.deepEqual(jsonc(text(f.target())).mcpServers??{},{});assert.match(text(f.target()),/private comment/);
    assert(!fs.existsSync(f.skill()));assert.deepEqual(state(f).records,{});assert.equal(state(f).pending,null);assert.deepEqual(f.snapshot(),rolled);
  });
});

for(const [client,original] of [
  ['qoder-cn','// private comment\r\n{"theme":"user-theme","mcpServers":{"private":{"command":"private-fixture","args":[]}}}\r\n'],
  ['codex','# private comment\r\nmodel = "private-model"\r\n[mcp_servers.private]\r\ncommand = "private-fixture"\r\nargs = []\r\n'],
  ['dsh','# private comment\r\n- set:\r\n    private: user-setting\r\n'],
])scenario('existing-config-upgrade-'+client,f=>{
  f.setup([client]);f.native(client,original);
  f.run(['select','--client',client,'--mcp','alpha']);f.run(['apply','--client',client]);
  const revised=f.config();revised.servers.alpha.args=['v2'];f.writeConfig(revised);
  const before=f.snapshot();f.run(['apply','--client',client],1);
  f.check('direct overwrite of old owned version refused without native changes',()=>assert.deepEqual(f.snapshot(),before));
  f.run(['rollback','--client',client,'--resource','alpha']);
  f.check('old private configuration preserved after removal',()=>{
    if(client==='qoder-cn'){assert.deepEqual(jsonc(text(f.target(client))),jsonc(original));assert.match(text(f.target(client)),/private comment/);}
    else assert.equal(text(f.target(client)),original);
  });
  f.run(['plan','--client',client,'--resource','alpha']);f.run(['apply','--client',client,'--resource','alpha']);f.run(['doctor','--client',client]);
  f.check('new version published and old private fields retained',()=>{assert.match(text(f.target(client)),/v2/);assert.match(text(f.target(client)),/private/);assert.equal(state(f).pending,null);});
  f.run(['rollback','--client',client,'--resource','alpha']);
  f.check('final rollback preserves private config',()=>client==='qoder-cn'?assert.deepEqual(jsonc(text(f.target(client))),jsonc(original)):assert.equal(text(f.target(client)),original));
});

scenario('unsupported-manifest-version',f=>{
  f.setup();const config=f.config();config.version=2;f.writeConfig(config);
  const before=f.snapshot();f.run(['select','--client','qoder-cn','--mcp','alpha'],1);f.run(['apply','--client','qoder-cn'],1);
  f.check('unknown version never silently migrates or edits native files',()=>assert.deepEqual(f.snapshot(),before));
});

for(const [name,args,alreadyApplied] of [
  ['empty-client',['apply','--client',''],false],
  ['empty-resource',['apply','--client','qoder-cn','--resource',''],false],
  ['empty-rollback-resource',['rollback','--client','qoder-cn','--resource',''],true],
])scenario(name,f=>{
  f.setup(['qoder-cn','gemini']);
  for(const client of ['qoder-cn','gemini'])f.run(['select','--client',client,'--mcp','alpha,beta']);
  if(alreadyApplied)f.run(['apply']);const before=f.snapshot();
  f.run(args,1);f.check('explicit empty scope cannot broaden mutation',()=>assert.deepEqual(f.snapshot(),before));
});

scenario('select-invalid-concurrent-edit',async f=>{
  f.setup(['qoder-cn','gemini']);
  const a=await f.paused(['select','--client','qoder-cn','--skills','missing-skill'],'read-before',path.join(f.root,'catalog/mcp.json'));
  f.run(['select','--client','gemini','--mcp','beta']);const b=f.snapshot();
  fs.writeFileSync(a.release,'resume');await a.finished;
  f.events.push({action:'failed-selection-exit',command:a.command,status:a.status,stderr:a.stderr,after:f.snapshot()});
  f.check('failed selection preserves a second CLI successful manifest write',()=>{assert.equal(a.status,1);assert.deepEqual(f.snapshot(),b);});
});

scenario('select-valid-concurrent-edit',async f=>{
  f.setup();
  const a=await f.paused(['select','--client','qoder-cn','--mcp','alpha'],'read-before',path.join(f.root,'catalog/mcp.json'));
  f.run(['select','--client','qoder-cn','--mcp','beta']);const b=f.snapshot();
  fs.writeFileSync(a.release,'resume');await a.finished;
  f.events.push({action:'concurrent-selection-exit',command:a.command,status:a.status,stdout:a.stdout,stderr:a.stderr,after:f.snapshot()});
  f.check('stale successful selection is rejected instead of falsely claiming applied selection',()=>{assert.equal(a.status,1);assert.deepEqual(f.snapshot(),b);});
});

scenario('select-killed-before-validation',async f=>{
  f.setup();const before=f.snapshot();
  const a=await f.paused(['select','--client','qoder-cn','--skills','missing-skill'],'read-before',path.join(f.root,'catalog/mcp.json'));
  await f.finish(a,true);
  f.check('killed unvalidated selection leaves original manifest intact',()=>assert.deepEqual(f.snapshot(),before));
  f.run(['select','--client','qoder-cn','--mcp','alpha']);f.run(['apply','--client','qoder-cn']);
});

scenario('concurrent-publish-lock',async f=>{
  f.setup();f.run(['select','--client','qoder-cn','--skills','demo-skill','--mcp','alpha']);
  const a=await f.paused(['apply','--client','qoder-cn'],'rename-after',f.stateFile),paused=f.snapshot();
  f.run(['apply','--client','qoder-cn'],1);
  f.check('second publisher cannot change pending state or targets',()=>assert.deepEqual(f.snapshot(),paused));
  await f.finish(a);f.run(['doctor','--client','qoder-cn']);
  f.check('first publisher completes; retry is idempotent',()=>assert.equal(f.run(['apply','--client','qoder-cn']).json.changes,0));
});

for(const boundary of ['prepared','first-target','rollback-target'])scenario('sigkill-recovery-'+boundary,async f=>{
  f.setup();f.native('qoder-cn','// retain\n{"privateSetting":"keep"}\n');
  f.run(['select','--client','qoder-cn','--skills','demo-skill','--mcp','alpha']);
  const rollback=boundary==='rollback-target';
  if(rollback)f.run(['apply','--client','qoder-cn']);
  const a=await f.paused([rollback?'rollback':'apply','--client','qoder-cn'],'rename-after',boundary==='prepared'?f.stateFile:rollback?f.target():f.skill());
  await f.finish(a,true);
  f.check('actual killed process leaves explicit pending state and lock',()=>{assert(state(f).pending);assert(fs.existsSync(f.lock));});
  const stopped=f.snapshot();f.run(['recover'],1);
  f.check('stale lock is not silently removed',()=>assert.deepEqual(f.snapshot(),stopped));
  f.removeConfirmedStaleLock(a);
  f.run(['plan','--client','qoder-cn'],1);f.run(['recover']);
  const recovered=f.snapshot();f.run(['recover']);
  f.check('recovery is repeatable and commits ownership only when done',()=>{assert.deepEqual(f.snapshot(),recovered);assert.equal(state(f).pending,null);assert.equal(fs.existsSync(f.skill()),!rollback);assert.equal(jsonc(text(f.target())).privateSetting,'keep');if(rollback)assert.deepEqual(state(f).records,{});});
  if(!rollback){f.run(['doctor','--client','qoder-cn']);f.run(['rollback','--client','qoder-cn']);}
});

scenario('recovery-target-conflict',async f=>{
  f.setup();f.native('qoder-cn','{"privateSetting":"original"}\n');
  f.run(['select','--client','qoder-cn','--skills','demo-skill','--mcp','alpha']);
  const a=await f.paused(['apply','--client','qoder-cn'],'rename-after',f.stateFile);await f.finish(a,true);f.removeConfirmedStaleLock(a);
  const original=text(f.target());f.native('qoder-cn','{"privateSetting":"concurrent-user-edit"}\n');const conflict=f.snapshot();
  f.run(['recover'],1);
  f.check('conflict stops all recovered writes and preserves concurrent user data',()=>{assert.deepEqual(f.snapshot(),conflict);assert(!fs.existsSync(f.skill()));});
  fs.writeFileSync(path.join(f.base,'saved-user-edit.json'),text(f.target()));
  f.events.push({action:'fixture-only-manual-resolution',savedConcurrentEdit:text(f.target()),restoredBefore:original});
  f.native('qoder-cn',original);f.run(['recover']);f.run(['doctor','--client','qoder-cn']);
});

scenario('rollback-preserves-edited-owned-entry',f=>{
  f.setup();f.run(['select','--client','qoder-cn','--mcp','alpha']);f.run(['apply','--client','qoder-cn']);
  const doc=jsonc(text(f.target()));doc.mcpServers.alpha.args=['user-edited'];doc.privateSetting='keep';f.native('qoder-cn',JSON.stringify(doc)+'\n');
  const before=f.snapshot();f.run(['rollback','--client','qoder-cn'],1);
  f.check('rollback refuses edited owned entry and retains receipt',()=>assert.deepEqual(f.snapshot(),before));
});
