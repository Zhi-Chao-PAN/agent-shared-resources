import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager, CONFIG} from '../src/manager.mjs';
import {transform} from '../src/format.mjs';
import {tree} from '../src/files.mjs';

function fixture(t) {
  const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ars-transactions-')));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const root=path.join(temp,'repo'),home=path.join(temp,'home');
  const source=path.join(root,'skills/demo-skill'),target=path.join(home,'skills/demo-skill');
  for(const dir of [source,home,path.join(root,'catalog')])fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(source,'SKILL.md'),'---\nname: demo-skill\ndescription: Synthetic fixture.\n---\nFixture body.\n');
  for(const name of ['skills','mcp'])fs.writeFileSync(path.join(root,'catalog',name+'.json'),'{}');
  const file=path.join(home,'client/settings.json'),before='{\n// Private comment\n"private":"keep-me","mcpServers":{}\n}\n';
  fs.mkdirSync(path.dirname(file));fs.writeFileSync(file,before);
  const config={version:1,clients:{'qoder-cn':{skills:['demo-skill'],mcp:[],skillsDir:path.dirname(target),mcpFile:file}},skills:{'demo-skill':'skills/demo-skill'},servers:{one:{command:'never-executed',args:[]},two:{command:'never-executed-two',args:[]}},runtime:{}};
  const save=()=>fs.writeFileSync(path.join(root,CONFIG),JSON.stringify(config));
  save();
  return {root,home,source,target,file,before,config,save,manager:()=>new Manager({root,home})};
}

test('scoped publication cannot write a config inside an already managed skill',t=>{
  const f=fixture(t);f.manager().apply();
  const state=fs.readFileSync(f.manager().stateFile,'utf8'),body=fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8');
  const nested=path.join(f.target,'settings.json');
  f.config.clients['qoder-cn'].mcp=['one'];f.config.clients['qoder-cn'].mcpFile=nested;f.save();
  assert.throws(()=>f.manager().apply({resource:'one'}),/Overlapping publication targets/);
  assert.equal(fs.existsSync(nested),false);
  assert.equal(fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8'),body);
  assert.equal(fs.readFileSync(f.manager().stateFile,'utf8'),state);
});

test('scoped publication cannot give a second adapter ownership of the same config',t=>{
  const f=fixture(t);f.config.clients['qoder-cn'].skills=[];f.config.clients['qoder-cn'].mcp=['one'];f.save();f.manager().apply();
  const before=fs.readFileSync(f.file,'utf8'),state=fs.readFileSync(f.manager().stateFile,'utf8');
  f.config.clients.qoder={skills:[],mcp:['two'],mcpFile:f.file};f.save();
  assert.throws(()=>f.manager().apply({client:'qoder'}),/Overlapping publication targets/);
  assert.equal(fs.readFileSync(f.file,'utf8'),before);
  assert.equal(fs.readFileSync(f.manager().stateFile,'utf8'),state);
});

for(const field of ['mcpFile','skillsDir'])test('case alias of manager state is rejected: '+field,t=>{
  const f=fixture(t),c=f.config.clients['qoder-cn'];
  c.skills=field==='skillsDir'?['demo-skill']:[];c.mcp=field==='mcpFile'?['one']:[];
  c[field]=path.join(f.home,'.AGENT-SHARED-RESOURCES',field==='mcpFile'?'native.json':'skills');f.save();
  assert.throws(()=>f.manager().apply(),/outside manager state/);
  assert.equal(fs.existsSync(f.manager().stateFile),false);
  assert.equal(fs.existsSync(c[field]),false);
});

test('case-only native aliases are refused before a transaction is recorded',t=>{
  const f=fixture(t),c=f.config.clients['qoder-cn'];c.skills=[];c.mcp=['one'];
  f.config.clients.qoder={skills:[],mcp:['two'],mcpFile:path.join(path.dirname(f.file),'SETTINGS.JSON')};f.save();
  assert.throws(()=>f.manager().apply(),/Overlapping publication targets/);
  assert.equal(fs.readFileSync(f.file,'utf8'),f.before);
  assert.equal(fs.existsSync(f.manager().stateFile),false);
});

test('planning uses one native snapshot so an edit and revert cannot strand recovery',t=>{
  const f=fixture(t),c=f.config.clients['qoder-cn'];c.skills=[];c.mcp=['one'];f.save();
  const originalRead=fs.readFileSync,transient=f.before.replace('keep-me','transient-private-edit');
  let reads=0,error;
  const mock=t.mock.method(fs,'readFileSync',function(file,...args) {
    const result=originalRead.call(this,file,...args);
    if(file===f.file) {
      // A client edits, then reverts, between the publisher's native reads.
      if(++reads===1)fs.writeFileSync(f.file,transient);
      else if(reads===2)fs.writeFileSync(f.file,f.before);
    }
    return result;
  });
  try{f.manager().apply();}catch(e){error=e;}finally{mock.mock.restore();}
  assert(error,'The injected edit must interrupt the original transaction');
  assert.equal(f.manager().recover().ok,true);
  const actual=originalRead(f.file,'utf8');
  assert.equal(actual.includes('transient-private-edit'),false);
  assert(actual.includes('keep-me'));
  assert.equal(f.manager().state().state.pending,null);
  assert(actual.includes('"one"'));
});

test('Unicode-normalization aliases cannot create a partially written transaction',t=>{
  const f=fixture(t),c=f.config.clients['qoder-cn'];
  const first=path.join(path.dirname(f.file),'caf\u00e9.json'),second=path.join(path.dirname(f.file),'cafe\u0301.json');
  fs.renameSync(f.file,first);c.skills=[];c.mcp=['one'];c.mcpFile=first;
  f.config.clients.qoder={skills:[],mcp:['two'],mcpFile:second};f.save();
  assert.throws(()=>f.manager().apply(),/Overlapping publication targets/);
  assert.equal(fs.readFileSync(first,'utf8'),f.before);
  assert.equal(fs.existsSync(f.manager().stateFile),false);
});

test('recovery rejects a recorded write inside an older managed skill before any writes',t=>{
  const f=fixture(t);f.manager().apply();
  const nested=path.join(f.target,'settings.json'),value={command:'never-executed',args:[]};
  f.config.clients['qoder-cn'].mcp=['one'];f.config.clients['qoder-cn'].mcpFile=nested;f.save();
  const m=f.manager(),state=m.state().state;
  const row={client:'qoder-cn',kind:'config',resource:'one',name:'one',path:nested,layout:{kind:'json'},keys:['mcpServers','one'],value};
  state.pending={id:'00000000-0000-4000-8000-000000000001',records:{...state.records,[m.key(row)]:row},operations:[{kind:'config',client:'qoder-cn',path:nested,before:null,after:transform(null,row.layout,row.name,row.keys,value)}]};
  m.save(state);
  const receipt=fs.readFileSync(m.stateFile,'utf8'),body=fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8');
  assert.throws(()=>f.manager().recover(),/Overlapping publication targets/);
  assert.equal(fs.existsSync(nested),false);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),receipt);
  assert.equal(fs.readFileSync(path.join(f.target,'SKILL.md'),'utf8'),body);
});

for(const scoped of [false,true])test('native writes cannot modify a '+(scoped?'previously owned':'selected')+' Skill source',t=>{
  const f=fixture(t),source=path.join(f.home,'reviewed-source'),file=path.join(source,'settings.json');
  fs.renameSync(f.source,source);fs.writeFileSync(file,f.before);
  f.config.skills['demo-skill']=source;f.save();
  if(scoped)f.manager().apply();
  const state=scoped?fs.readFileSync(f.manager().stateFile,'utf8'):null,digest=tree(source);
  f.config.clients['qoder-cn'].mcp=['one'];f.config.clients['qoder-cn'].mcpFile=file;f.save();
  assert.throws(()=>f.manager().apply(scoped?{resource:'one'}:{}),/overlaps a Skill source/);
  assert.equal(tree(source),digest);assert.equal(fs.readFileSync(file,'utf8'),f.before);
  if(scoped)assert.equal(fs.readFileSync(f.manager().stateFile,'utf8'),state);
  else {assert.equal(fs.existsSync(f.target),false);assert.equal(fs.existsSync(f.manager().stateFile),false);}
});

test('recovery cannot write into a recorded Skill source',t=>{
  const f=fixture(t),source=path.join(f.home,'reviewed-source'),file=path.join(source,'settings.json');
  fs.renameSync(f.source,source);fs.writeFileSync(file,f.before);
  f.config.skills['demo-skill']=source;f.save();f.manager().apply();
  f.config.clients['qoder-cn'].mcp=['one'];f.config.clients['qoder-cn'].mcpFile=file;f.save();
  const m=f.manager(),state=m.state().state,value={command:'never-executed',args:[]};
  const row={client:'qoder-cn',kind:'config',resource:'one',name:'one',path:file,layout:{kind:'json'},keys:['mcpServers','one'],value};
  state.pending={id:'00000000-0000-4000-8000-000000000002',records:{...state.records,[m.key(row)]:row},operations:[{kind:'config',client:'qoder-cn',path:file,before:f.before,after:transform(f.before,row.layout,row.name,row.keys,value)}]};
  m.save(state);
  const receipt=fs.readFileSync(m.stateFile,'utf8'),digest=tree(source);
  assert.throws(()=>f.manager().recover(),/overlaps a Skill source/);
  assert.equal(tree(source),digest);
  assert.equal(fs.readFileSync(file,'utf8'),f.before);
  assert.equal(fs.readFileSync(m.stateFile,'utf8'),receipt);
});
