import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CliFixture} from './support/cli-fixture.mjs';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function scenario(name,fn){test(name,async()=>{const f=new CliFixture(name);let error;try{await fn(f);}catch(e){error=e;throw e;}finally{await f.close(error);}});}

for(const command of ['help','--help','version','--version','clients','resources','init','select'])for(const value of ['','alpha']){
  scenario('unsupported-resource-'+(command.startsWith('--')?'alias-'+command.slice(2):command)+'-'+(value?'named':'empty'),f=>{
    if(command==='resources')fs.cpSync(path.join(source,'skills'),path.join(f.root,'skills'),{recursive:true});
    if(command==='select')f.setup();
    const before=f.snapshot();
    const result=f.run([command,...(command==='select'?['--client','qoder-cn','--mcp','alpha']:[]),'--resource',value],1);
    f.check('unsupported filter is rejected before any mutation',()=>{assert.match(result.error,/not supported/);assert.deepEqual(f.snapshot(),before);});
  });
}
scenario('unsupported-client-init',f=>{
  const before=f.snapshot();f.run(['init','--client','qoder-cn'],1);
  f.check('init does not imply a selected client',()=>assert.deepEqual(f.snapshot(),before));
});
scenario('empty-scopes-all-scoped-commands',f=>{
  f.setup();f.run(['select','--client','qoder-cn','--mcp','alpha,beta']);f.run(['apply','--client','qoder-cn']);
  for(const command of ['plan','apply','doctor','rollback','recover','trial'])for(const flag of ['--client','--resource']){
    const before=f.snapshot();f.run([command,flag,''],1);
    f.check(command+' '+flag+' empty cannot mutate or widen scope',()=>assert.deepEqual(f.snapshot(),before));
  }
});
scenario('empty-select-values',f=>{
  f.setup();
  for(const flag of ['--client','--skills','--mcp','--home']){
    const before=f.snapshot();const args=flag==='--client'?['select',flag,'']:['select','--client','qoder-cn',flag,''];
    f.run(args,1);f.check('empty select '+flag+' leaves original state',()=>assert.deepEqual(f.snapshot(),before));
  }
});
scenario('empty-home-cannot-redirect-apply-to-cwd',f=>{
  f.setup();f.run(['select','--client','qoder-cn','--mcp','alpha']);const before=f.snapshot();
  const wrongTarget=path.join(f.root,'native/qoder-cn.jsonc'),wrongState=path.join(f.root,'.agent-shared-resources/state.json');
  try{f.run(['apply','--client','qoder-cn','--home',''],1);}
  finally{f.events.push({action:'outside-synthetic-home-check',wrongTarget:{path:wrongTarget,text:fs.existsSync(wrongTarget)?fs.readFileSync(wrongTarget,'utf8'):null},wrongState:{path:wrongState,text:fs.existsSync(wrongState)?fs.readFileSync(wrongState,'utf8'):null}});}
  f.check('empty home cannot write native files or receipts into cwd',()=>{assert.deepEqual(f.snapshot(),before);assert(!fs.existsSync(wrongTarget));assert(!fs.existsSync(wrongState));});
});
