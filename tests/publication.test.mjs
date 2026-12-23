import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Manager,CONFIG} from '../src/manager.mjs';
import {CLIENTS,clientPaths} from '../src/clients.mjs';
import {tree} from '../src/files.mjs';

function fixture(t,client='qoder-cn',platform=process.platform) {
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ars-test-'))),root=path.join(tmp,'repo'),home=path.join(tmp,'home');
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  for(const dir of [root,home,path.join(root,'catalog'),path.join(root,'skills/demo-skill')])fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(root,'skills/demo-skill/SKILL.md'),'---\nname: demo-skill\ndescription: Fixture only.\n---\n\nFixture skill body.\n');
  fs.writeFileSync(path.join(root,'catalog/skills.json'),JSON.stringify({'demo-skill':{source:'skills/demo-skill',sha256:tree(path.join(root,'skills/demo-skill'))}}));
  fs.writeFileSync(path.join(root,'catalog/mcp.json'),JSON.stringify({'shared-context7':{service:'context7'}}));
  const selected={skills:['demo-skill'],mcp:['shared-context7']};
  if(!CLIENTS[client].skills)selected.skillsDir=client+'/skills';
  if(platform==='win32'&&!CLIENTS[client].windows){selected.mcpFile=client+'/settings.json';selected.skillsDir=client+'/skills';}
  const cfg={version:1,clients:{[client]:selected},skills:{},servers:{},runtime:{}};
  const save=()=>fs.writeFileSync(path.join(root,CONFIG),JSON.stringify(cfg,null,2)+'\n');save();
  const m=()=>new Manager({root,home,platform});
  const layout=clientPaths(client,selected,home,platform),file=layout.mcpFile;
  const before=layout.kind==='toml'?'# private comment\nmodel="keep-private"\n[mcp_servers.private]\ncommand="private-command"\n'
    :layout.kind==='yaml'?'- id: skill-filesystem\n  config:\n    cwd: !!js process.cwd()\n- insert:\n  - id: private\n    config:\n      serverName: private\n      command: keep-private\n'
    :layout.nested?'{\n// private comment\n"private":"keep-private","mcp":{"servers":{"private":{"command":"private-command"}}},"permissions":{"ask":["Edit"],"sandbox":true}}\n'
    :'{\n// private comment\n"private":"keep-private","permissions":{"ask":["Edit"],"sandbox":true},"mcpServers":{"private":{"command":"private-command"}}}\n';
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,before);
  return {root,home,cfg,save,m,layout,file,before,target:path.join(layout.skillsDir,'demo-skill')};
}

for(const client of Object.keys(CLIENTS)) {
  test(client+': preview is read-only; publish is scoped and idempotent; rollback keeps later edits',t=>{
    const f=fixture(t,client),m=f.m();assert.equal(m.plan().changes,2);
    assert(!fs.existsSync(m.stateDir));assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
    assert.equal(m.apply().changes,2);assert.equal(m.doctor().ok,true);
    const published=fs.readFileSync(f.file,'utf8');assert(published.includes('keep-private'));assert(published.includes('shared-context7'));
    assert.equal(m.apply().changes,0);assert.equal(fs.readFileSync(f.file,'utf8'),published);
    fs.writeFileSync(f.file,published.replace('keep-private','later-private-edit'));
    assert.equal(m.rollback({client}).ok,true);assert(!fs.existsSync(f.target));
    const after=fs.readFileSync(f.file,'utf8');assert(after.includes('later-private-edit'));assert(!after.includes('shared-context7'));
    if(f.layout.kind==='json'){assert(after.includes('sandbox'));assert(after.includes('private comment'));}
  });
}

test('one conflict prevents all planned native mutations',t=>{
  const f=fixture(t);f.cfg.servers['shared-context7']={command:'configured',args:[]};f.save();
  fs.writeFileSync(f.file,JSON.stringify({mcpServers:{'shared-context7':{command:'private',args:[]}},permissions:{ask:['Edit']}}));
  const before=fs.readFileSync(f.file);assert.throws(()=>f.m().apply(),/preserving/);assert(!fs.existsSync(f.target));assert.deepEqual(fs.readFileSync(f.file),before);
});
test('CLI plan reports mixed resource actions in a synthetic home',t=>{
  const f=fixture(t);
  // Let the real CLI find the fixture's manifest and catalog next to its entry point.
  const cli=path.join(f.root,'bin','ars.mjs');
  fs.mkdirSync(path.dirname(cli));
  fs.copyFileSync(new URL('../bin/ars.mjs',import.meta.url),cli);
  fs.copyFileSync(new URL('../package.json',import.meta.url),path.join(f.root,'package.json'));
  fs.symlinkSync(fileURLToPath(new URL('../src',import.meta.url)),path.join(f.root,'src'),'junction');
  const run=(command,...flags)=>spawnSync(process.execPath,[cli,command,'--home',f.home,...flags],{
    encoding:'utf8',cwd:f.root,env:{HOME:f.home,USERPROFILE:f.home,TMPDIR:f.home,TEMP:f.home,TMP:f.home},
  });

  const server={command:'fixture-only',args:[]};
  f.cfg.clients['qoder-cn'].mcp=['different','same','missing'];
  f.cfg.servers={different:server,same:server,missing:server};
  f.save();
  const config=JSON.stringify({mcpServers:{different:{command:'other',args:[]},same:server}});
  fs.writeFileSync(f.file,config);
  fs.mkdirSync(f.target,{recursive:true});
  const skillFile=path.join(f.target,'SKILL.md');
  fs.writeFileSync(skillFile,'local content');
  const before=tree(f.home);
  const manifest=path.join(f.root,CONFIG),selection=fs.readFileSync(manifest,'utf8');

  const blocked=run('plan','--paths','relative');
  assert.equal(blocked.status,1,blocked.stderr);
  assert.equal(blocked.stdout,'');
  const report=JSON.parse(blocked.stderr);
  assert.equal(report.ok,false);
  assert.equal(report.changes,0);
  assert.equal(report.pathBase,'home');
  assert.deepEqual(report.entries.map(({resource,action,path})=>[resource,action,path]),[
    ['different','conflict','.qoder-cn/settings.json'],
    ['same','existing-identical-unowned','.qoder-cn/settings.json'],
    ['missing','add','.qoder-cn/settings.json'],
    ['demo-skill','conflict','.qoder-cn/skills/demo-skill'],
  ]);
  assert.match(report.entries[0].reason,/differ/i);
  assert.match(report.entries[3].reason,/differ/i);

  const filtered=run('plan','--resource','missing');
  assert.equal(filtered.status,0,filtered.stderr);
  assert.equal(filtered.stderr,'');
  const scoped=JSON.parse(filtered.stdout);
  assert.equal(scoped.changes,1);
  assert.deepEqual(scoped.entries,[{client:'qoder-cn',resource:'missing',path:f.file,action:'add'}]);
  assert.equal(tree(f.home),before);
  assert.equal(fs.readFileSync(manifest,'utf8'),selection);

  const refused=run('apply');
  assert.equal(refused.status,1);
  assert.match(JSON.parse(refused.stderr).error,/preserving/);
  assert.equal(fs.readFileSync(f.file,'utf8'),config);
  assert.equal(fs.readFileSync(skillFile,'utf8'),'local content');
  assert(!fs.existsSync(f.m().stateFile));

  fs.writeFileSync(f.file,'{');
  const malformed=run('plan','--paths','relative');
  assert.equal(malformed.status,1);
  const error=JSON.parse(malformed.stderr);
  assert.match(error.error,/Invalid JSON/);
  assert.equal(error.entries,undefined);
});
test('later user edits to a managed skill refuse rollback without touching other resources',t=>{
  const f=fixture(t),m=f.m();m.apply();fs.appendFileSync(path.join(f.target,'SKILL.md'),'\nUser edits\n');
  const before=fs.readFileSync(f.file);assert.throws(()=>m.rollback({client:'qoder-cn'}),/changed/);assert.deepEqual(fs.readFileSync(f.file),before);assert(fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8').includes('User edits'));
});
test('identical pre-existing skills are not claimed or removed',t=>{
  const f=fixture(t);fs.mkdirSync(path.dirname(f.target),{recursive:true});fs.cpSync(path.join(f.root,'skills/demo-skill'),f.target,{recursive:true});
  const m=f.m();m.apply();m.rollback({client:'qoder-cn'});assert(fs.existsSync(f.target));
});
test('partial transactions are explicit, recoverable, and idempotent',t=>{
  const f=fixture(t),m=f.m(),perform=m.perform.bind(m);let count=0;
  m.perform=(...args)=>{if(++count===2)throw new Error('simulated interruption');return perform(...args);};
  assert.throws(()=>m.apply(),/simulated/);assert(fs.existsSync(f.target));assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
  assert.throws(()=>f.m().plan(),/recover/);assert.equal(f.m().recover().ok,true);assert.equal(f.m().doctor().ok,true);assert.equal(f.m().recover().changes,0);
});
test('a read-only config directory leaves recoverable work after the Skill copy', {skip:process.platform==='win32'}, t=>{
  const f=fixture(t),manager=f.m();
  const directory=path.dirname(f.file),mode=fs.statSync(directory).mode&0o777;
  fs.mkdirSync(path.dirname(f.target),{recursive:true});
  fs.chmodSync(directory,0o500);
  try {
    try {
      fs.accessSync(directory,fs.constants.W_OK);
      return t.skip('This user can still write the read-only fixture directory');
    } catch(error) { assert.equal(error.code,'EACCES'); }
    assert.equal(manager.plan().changes,2);
    assert.throws(()=>manager.apply(),{code:'EACCES'});
    assert(fs.existsSync(f.target));
    assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
    assert.equal(manager.state().state.pending.operations.length,2);
    assert.throws(()=>manager.apply(),/recover/);
  } finally {
    fs.chmodSync(directory,mode);
  }
  assert.equal(f.m().recover().ok,true);
  assert.equal(f.m().state().state.pending,null);
  assert.equal(f.m().doctor().changes,0);
  assert.equal(f.m().recover().changes,0);
});
test('recovery refuses a concurrent native edit; it never restores a whole private config blindly',t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.apply());
  fs.writeFileSync(f.file,f.before+'\n// concurrent user edit\n');assert.throws(()=>f.m().recover(),/Concurrent/);assert(fs.readFileSync(f.file,'utf8').includes('concurrent user edit'));
});
test('Windows unknown layouts require explicit native paths',t=>{
  const f=fixture(t,'workbuddy','win32');delete f.cfg.clients.workbuddy.mcpFile;f.save();assert.throws(()=>f.m().plan(),/Windows path/);
});
test('documented Windows home defaults are exercised without requiring symlink privileges',t=>{
  const f=fixture(t,'qoder-cn','win32');assert.equal(f.m().apply().ok,true);assert.equal(fs.lstatSync(f.target).isSymbolicLink(),false);assert.equal(f.m().doctor().ok,true);
});
test('Claude Code uses user scope and preserves unrelated state in ~/.claude.json',t=>{
  const f=fixture(t,'claude');assert.equal(f.file,path.join(f.home,'.claude.json'));assert.equal(f.target,path.join(f.home,'.claude/skills/demo-skill'));
  assert.equal(f.m().apply().ok,true);assert.equal(f.m().doctor().ok,true);
  const published=fs.readFileSync(f.file,'utf8');assert(published.includes('keep-private'));assert(published.includes('sandbox'));assert(published.includes('shared-context7'));assert(published.includes('private comment'));
});
test('a resource filter rolls a resource back across clients without touching other resources',t=>{
  const f=fixture(t);f.cfg.clients.codex={skills:['demo-skill'],mcp:[]};f.save();
  const codexFile=path.join(f.home,'.codex/config.toml');fs.mkdirSync(path.dirname(codexFile),{recursive:true});fs.writeFileSync(codexFile,'model="keep-private"\n');
  const m=f.m();assert.equal(m.apply().ok,true);
  assert.equal(m.rollback({resource:'demo-skill'}).ok,true);
  assert(!fs.existsSync(f.target));assert(!fs.existsSync(path.join(f.home,'.codex/skills/demo-skill')));
  assert(fs.readFileSync(codexFile,'utf8').includes('keep-private'));
  assert(fs.readFileSync(f.file,'utf8').includes('shared-context7'));
});
test('Qoder per-name visibility changes preserve its account, MCP and permission settings',t=>{
  const f=fixture(t);f.cfg.clients['qoder-cn'].hiddenSkills=['retired-skill'];f.save();const m=f.m();m.apply();
  assert(fs.readFileSync(f.file,'utf8').includes('"off"'));m.rollback({client:'qoder-cn',resource:'hide-retired-skill'});
  const after=fs.readFileSync(f.file,'utf8');assert(after.includes('shared-context7'));assert(after.includes('sandbox'));assert(!after.includes('retired-skill'));
});
test('malformed and duplicate native keys refuse before copying skills',t=>{
  const f=fixture(t);for(const broken of ['{broken','{"mcpServers":{},"mcpServers":{}}']){fs.writeFileSync(f.file,broken);assert.throws(()=>f.m().apply());assert(!fs.existsSync(f.target));}
});
test('native symlinks and Windows junctions are not followed',t=>{
  const f=fixture(t),parent=path.dirname(f.file),other=path.join(f.home,'redirect');fs.renameSync(parent,other);
  fs.symlinkSync(other,parent,process.platform==='win32'?'junction':'dir');assert.throws(()=>f.m().apply(),/Symlink\/junction/);assert.equal(fs.readFileSync(path.join(other,'settings.json'),'utf8'),f.before);
});
test('nested source links cannot escape a skill',t=>{
  const f=fixture(t),source=path.join(f.root,'skills/demo-skill'),outside=path.join(f.home,'outside');fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(source,'linked'),process.platform==='win32'?'junction':'dir');assert.throws(()=>f.m().apply(),/link|Symlink/);assert(!fs.existsSync(f.target));
});
test('a forged receipt cannot redirect rollback to another file',t=>{
  const f=fixture(t),m=f.m();m.apply();const state=JSON.parse(fs.readFileSync(m.stateFile,'utf8')),key=Object.keys(state.records)[0],row=state.records[key];delete state.records[key];row.path=path.join(f.home,'private.txt');state.records[m.key(row)]=row;fs.writeFileSync(m.stateFile,JSON.stringify(state));
  fs.writeFileSync(row.path,'private');assert.throws(()=>f.m().rollback({client:'qoder-cn'}),/Receipt path/);assert.equal(fs.readFileSync(row.path,'utf8'),'private');
});
test('two client ids cannot alias the same config file',t=>{
  const f=fixture(t);f.cfg.clients.qoder={skills:[],mcp:['shared-context7'],mcpFile:f.file};f.save();assert.throws(()=>f.m().apply(),/same native file/);assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
});
for(const [variation,first,second] of [
  ['case','Project Notes.json','project notes.json'],
  ['Unicode composition','Caf\u00e9 Notes.json','Cafe\u0301 Notes.json'],
  ['interior spaces','Team Notes.json','Team  Notes.json'],
])test('preflight reserves portable aliases even on case-sensitive filesystems: '+variation,t=>{
  const f=fixture(t),directory=path.join(f.home,'Client Files');
  fs.mkdirSync(directory);
  const original=path.join(directory,first),alternate=path.join(directory,second);
  const content='{"theme":"fixture"}\n';
  fs.writeFileSync(original,content,{flag:'wx'});
  // Only one entry exists in this fresh directory. Let the actual filesystem do the lookup.
  const sameFile=fs.existsSync(alternate);
  if(!sameFile)fs.writeFileSync(alternate,content,{flag:'wx'});
  const select=mcpFile=>({skills:[],mcp:['sample'],mcpFile});
  f.cfg.clients={qoder:select(original),gemini:select(alternate)};
  f.cfg.servers={sample:{command:'fixture-only',args:[]}};
  f.save();

  const manager=f.m();
  if(variation!=='interior spaces')assert.throws(()=>manager.plan(),/Two client adapters target the same native file/);
  else {
    const plan=manager.plan();
    assert.equal(plan.changes,2);
    assert.deepEqual(plan.entries.map(entry=>entry.path),[original,alternate]);
  }
  assert.equal(manager.plan({client:'gemini'}).entries[0].path,alternate);
  assert.equal(fs.readFileSync(original,'utf8'),content);
  assert.equal(fs.readFileSync(alternate,'utf8'),content);
  assert(!fs.existsSync(manager.stateDir));
});
test('no implicit credentials or approval fields are accepted in shared server definitions',t=>{
  const f=fixture(t);f.cfg.servers['shared-context7']={command:'node',args:[],env:{SECRET:'not-a-real-secret'}};f.save();assert.throws(()=>f.m().apply(),/Unsupported/);
});
test('recovery validates intended entry edits before touching a native file',t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.apply());
  const state=JSON.parse(fs.readFileSync(m.stateFile,'utf8')),op=state.pending.operations.find(x=>x.kind==='config');
  const original=op.after;op.after=op.after.replace(/"sandbox"\s*:\s*true/,'"sandbox":false');assert.notEqual(op.after,original);
  fs.writeFileSync(m.stateFile,JSON.stringify(state));assert.throws(()=>f.m().recover(),/Pending config differs/);assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
});

test('recovery preflights every target before resuming any native writes',t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause before first write');};
  assert.throws(()=>m.apply(),/pause/);
  const pending=fs.readFileSync(m.stateFile,'utf8');
  fs.writeFileSync(f.file,f.before+'\n// concurrent edit after interruption\n');
  const changed=fs.readFileSync(f.file,'utf8');
  assert.throws(()=>f.m().recover(),/Concurrent/);
  assert.equal(fs.existsSync(f.target),false,'a later config conflict must not publish an earlier skill');
  assert.equal(fs.readFileSync(f.file,'utf8'),changed);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),pending);
  // Restore only this synthetic edit and resume the original transaction.
  fs.writeFileSync(f.file,f.before);
  assert.equal(f.m().recover().ok,true);assert.equal(f.m().doctor().ok,true);
});

test('recovery rejects an omitted operation without committing false ownership',t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.apply(),/pause/);
  const state=JSON.parse(fs.readFileSync(m.stateFile,'utf8'));
  state.pending.operations=state.pending.operations.filter(op=>op.kind!=='skill');
  fs.writeFileSync(m.stateFile,JSON.stringify(state));const before=fs.readFileSync(m.stateFile,'utf8');
  assert.throws(()=>f.m().recover(),/ownership.*operation/i);
  assert.equal(fs.existsSync(f.target),false);assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),before);
});

test('recovery rejects receipt changes on an existing config entry',t=>{
  const f=fixture(t),m=f.m();m.apply();
  m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.rollback({resource:'demo-skill'}),/pause/);
  const state=JSON.parse(fs.readFileSync(m.stateFile,'utf8'));
  const config=Object.values(state.pending.records).find(row=>row.kind==='config');
  config.value.command='different-synthetic-command';
  fs.writeFileSync(m.stateFile,JSON.stringify(state));const before=fs.readFileSync(m.stateFile,'utf8');
  assert.throws(()=>f.m().recover(),/ownership.*operation|existing ownership/i);
  assert.equal(fs.existsSync(f.target),true);assert.equal(fs.readFileSync(m.stateFile,'utf8'),before);
  assert.equal(f.m().state().state.records[m.key(config)].value.command.includes('different-synthetic-command'),false);
});

test('recovery rejects a no-op config operation that would claim an existing entry',t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.apply(),/pause/);
  const state=JSON.parse(fs.readFileSync(m.stateFile,'utf8'));
  const op=state.pending.operations.find(row=>row.kind==='config');
  op.before=op.after;fs.writeFileSync(f.file,op.after);
  fs.writeFileSync(m.stateFile,JSON.stringify(state));const before=fs.readFileSync(m.stateFile,'utf8');
  assert.throws(()=>f.m().recover(),/no-op|unchanged/i);
  assert.equal(fs.existsSync(f.target),false);assert.equal(fs.readFileSync(m.stateFile,'utf8'),before);
});

for(const scope of [{client:'qoder-cn'},{resource:'demo-skill'}])test('recovery refuses a scope instead of resuming the whole pending transaction: '+JSON.stringify(scope),t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.apply(),/pause/);
  const before=fs.readFileSync(m.stateFile,'utf8');
  assert.throws(()=>f.m().recover(scope),/recover resumes the whole pending transaction/);
  assert.equal(fs.existsSync(f.target),false);assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),before);
});

test('recovery rejects an omitted rollback operation without forgetting ownership',t=>{
  const f=fixture(t),m=f.m();m.apply();m.perform=()=>{throw new Error('pause');};
  assert.throws(()=>m.rollback({client:'qoder-cn'}),/pause/);
  const state=JSON.parse(fs.readFileSync(m.stateFile,'utf8'));
  state.pending.operations=state.pending.operations.filter(op=>op.kind!=='skill');
  fs.writeFileSync(m.stateFile,JSON.stringify(state));
  const before=fs.readFileSync(m.stateFile,'utf8'),config=fs.readFileSync(f.file,'utf8');
  assert.throws(()=>f.m().recover(),/ownership.*operation/i);
  assert.equal(fs.existsSync(f.target),true);assert.equal(fs.readFileSync(f.file,'utf8'),config);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),before);
});

test('an interrupted rollback resumes completed removals and keeps unrelated settings',t=>{
  const f=fixture(t),m=f.m();m.apply();
  fs.writeFileSync(f.file,fs.readFileSync(f.file,'utf8').replace('keep-private','later-private-edit'));
  const perform=m.perform.bind(m);let calls=0;
  m.perform=(...args)=>{if(++calls===2)throw new Error('pause');return perform(...args);};
  assert.throws(()=>m.rollback({client:'qoder-cn'}),/pause/);
  assert.equal(f.m().recover().ok,true);assert.equal(f.m().recover().changes,0);
  assert.equal(fs.existsSync(f.target),false);
  assert(fs.readFileSync(f.file,'utf8').includes('later-private-edit'));
  assert(!fs.readFileSync(f.file,'utf8').includes('shared-context7'));
  assert.deepEqual(f.m().state().state.records,{});
});

test('reviewed source updates still use explicit rollback then apply',t=>{
  const f=fixture(t);f.cfg.skills['demo-skill']='skills/demo-skill';
  f.cfg.servers['shared-context7']={command:'synthetic-version-one',args:[]};f.save();f.m().apply();
  fs.writeFileSync(f.file,fs.readFileSync(f.file,'utf8').replace('keep-private','later-private-edit'));
  const oldConfig=fs.readFileSync(f.file,'utf8'),oldSkill=fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8');
  fs.appendFileSync(path.join(f.root,'skills/demo-skill/SKILL.md'),'\nReviewed version two.\n');
  f.cfg.servers['shared-context7']={command:'synthetic-version-two',args:[]};f.save();
  assert.throws(()=>f.m().apply(),/rollback|Rollback/);
  assert.equal(fs.readFileSync(f.file,'utf8'),oldConfig);assert.equal(fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8'),oldSkill);
  f.m().rollback({resource:'demo-skill'});f.m().rollback({resource:'shared-context7'});
  assert.equal(f.m().apply().ok,true);assert.equal(f.m().doctor().ok,true);
  assert(fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8').includes('Reviewed version two.'));
  assert(fs.readFileSync(f.file,'utf8').includes('synthetic-version-two'));
  assert(fs.readFileSync(f.file,'utf8').includes('later-private-edit'));
});

for(const boundary of ['outside-home','manager-state'])test('native path overrides reject '+boundary+' before writes',t=>{
  const f=fixture(t);
  const outside=path.join(path.dirname(f.home),'outside.json');fs.writeFileSync(outside,'synthetic sentinel');
  f.cfg.clients['qoder-cn'].mcpFile=boundary==='outside-home'?outside:path.join(f.home,'.agent-shared-resources/state.json');f.save();
  assert.throws(()=>f.m().apply(),/inside the user home and outside manager state/);
  assert.equal(fs.existsSync(f.target),false);assert.equal(fs.readFileSync(outside,'utf8'),'synthetic sentinel');
  assert.equal(fs.existsSync(path.join(f.home,'.agent-shared-resources/state.json')),false);
});

test('recovery rejects a native parent replaced by a symlink or junction',t=>{
  const f=fixture(t),m=f.m();m.perform=()=>{throw new Error('pause');};assert.throws(()=>m.apply(),/pause/);
  const originalState=fs.readFileSync(m.stateFile,'utf8');
  const parent=path.dirname(f.file),moved=path.join(f.home,'synthetic-redirect');fs.renameSync(parent,moved);
  fs.symlinkSync(moved,parent,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>f.m().recover(),/Symlink\/junction/);
  assert.equal(fs.readFileSync(path.join(moved,'settings.json'),'utf8'),f.before);
  assert.equal(fs.existsSync(path.join(moved,'skills/demo-skill')),false);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),originalState);
});

for(const client of ['qoder-cn','codex','dsh'])test(client+': explicitly reapply a removed managed entry without stranding recovery',t=>{
  const f=fixture(t,client);f.cfg.clients[client].skills=[];f.save();f.m().apply();
  const keys=Object.keys(f.m().state().state.records);
  // Simulate the client removing only our entry while retaining private edits.
  fs.writeFileSync(f.file,f.before.replace('keep-private','later-private-edit'));
  assert.equal(f.m().apply().ok,true);
  assert.equal(f.m().state().state.pending,null);
  assert.deepEqual(Object.keys(f.m().state().state.records),keys);
  assert.equal(f.m().doctor().ok,true);
  assert(fs.readFileSync(f.file,'utf8').includes('later-private-edit'));
  f.m().rollback({client});assert(fs.readFileSync(f.file,'utf8').includes('later-private-edit'));
});

for(const edit of ['removed','modified'])test('scoped publication leaves an unselected managed entry '+edit,t=>{
  const f=fixture(t);f.cfg.clients['qoder-cn'].skills=[];
  fs.writeFileSync(f.file,'{"private":"keep-private","mcpServers":{}}');
  f.cfg.servers['shared-context7']={command:'synthetic-first',args:[]};f.save();f.m().apply();
  const doc=JSON.parse(fs.readFileSync(f.file,'utf8'));
  if(edit==='removed')delete doc.mcpServers['shared-context7'];
  else doc.mcpServers['shared-context7'].command='synthetic-user-edit';
  fs.writeFileSync(f.file,JSON.stringify(doc));
  f.cfg.clients['qoder-cn'].mcp.push('second-server');
  f.cfg.servers['second-server']={command:'synthetic-second',args:[]};f.save();
  assert.equal(f.m().apply({resource:'second-server'}).ok,true);
  const after=JSON.parse(fs.readFileSync(f.file,'utf8'));
  assert.deepEqual(after.mcpServers['shared-context7'],doc.mcpServers['shared-context7']);
  assert.equal(after.mcpServers['second-server'].command,'synthetic-second');
  assert.equal(f.m().rollback({resource:'second-server'}).ok,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file,'utf8')).mcpServers,doc.mcpServers);
});

for(const client of ['qoder-cn','codex','dsh'])test(client+': reapply a removed entry alongside a new entry in selection order',t=>{
  const f=fixture(t,client);f.cfg.clients[client].skills=[];
  f.cfg.servers['shared-context7']={command:'synthetic-first',args:[]};f.save();f.m().apply();
  fs.writeFileSync(f.file,f.before.replace('keep-private','later-private-edit'));
  f.cfg.clients[client].mcp=['second-server','shared-context7'];
  f.cfg.servers['second-server']={command:'synthetic-second',args:[]};f.save();
  assert.equal(f.m().apply().ok,true);assert.equal(f.m().doctor().ok,true);
  assert(fs.readFileSync(f.file,'utf8').includes('synthetic-first'));
  assert(fs.readFileSync(f.file,'utf8').includes('synthetic-second'));
  f.m().rollback({client});assert(fs.readFileSync(f.file,'utf8').includes('later-private-edit'));
});

for(const field of ['mcpFile','skillsDir'])for(const foreign of ['C:\\fixture\\settings','C:/fixture/settings','\\\\fixture-server\\share\\settings','C:settings']) {
  test('POSIX rejects foreign Windows override '+field+': '+foreign,{skip:process.platform==='win32'},t=>{
    const f=fixture(t);f.cfg.clients['qoder-cn'][field]=foreign;f.save();const m=f.m();
    assert.throws(()=>m.apply(),/Windows-style client path/);
    assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
    assert.equal(fs.existsSync(f.target),false);
    assert.equal(fs.existsSync(path.join(f.home,foreign)),false);
    assert.equal(fs.existsSync(m.stateFile),false);
  });
}
