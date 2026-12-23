import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';

const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const preload=`import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
if(!path.isAbsolute(process.env.ARS_TEST_HOME??''))throw Error('Synthetic home required');
os.homedir=()=>process.env.ARS_TEST_HOME;
const hook=process.env.ARS_CLI_HOOK?JSON.parse(process.env.ARS_CLI_HOOK):null;
const read=fs.readFileSync,rename=fs.renameSync,write=fs.writeFileSync,exists=fs.existsSync;
let fired=false;
function pause(when,target){
  if(!hook||fired||hook.when!==when||path.resolve(String(target))!==hook.target)return;
  fired=true;write(hook.ready,JSON.stringify({pid:process.pid,when,target}));
  const start=Date.now();
  while(!exists(hook.release)){
    if(Date.now()-start>20000)throw Error('Test barrier timed out');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
  }
}
fs.readFileSync=function(file,...args){pause('read-before',file);return read.call(this,file,...args);};
fs.renameSync=function(from,to){const result=rename.call(this,from,to);pause('rename-after',to);return result;};
syncBuiltinESMExports();
`;
const digest=data=>crypto.createHash('sha256').update(data).digest('hex');
export class CliFixture {
  constructor(name){
    this.name=name;this.events=[];this.children=[];
    // Match the manager and Node's module loader when TMPDIR is an alias.
    this.base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ars-cli-')));
    this.root=path.join(this.base,'repo');this.home=path.join(this.base,'fresh home 中文');
    this.temp=path.join(this.base,'tmp');
    for(const p of [this.root,this.home,this.temp])fs.mkdirSync(p);
    for(const dir of ['src','bin','catalog'])fs.cpSync(path.join(source,dir),path.join(this.root,dir),{recursive:true});
    fs.copyFileSync(path.join(source,'package.json'),path.join(this.root,'package.json'));
    fs.symlinkSync(path.join(source,'node_modules'),path.join(this.root,'node_modules'),'junction');
    this.preload=path.join(this.base,'isolate.mjs');fs.writeFileSync(this.preload,preload);
    this.file=path.join(this.root,'agent-resources.local.json');
    this.stateFile=path.join(this.home,'.agent-shared-resources/state.json');
    this.lock=path.join(this.home,'.agent-shared-resources/publish.lock');
    this.events.push({action:'start',node:process.version,platform:process.platform,arch:process.arch,root:this.root,home:this.home,initial:this.snapshot()});
  }
  snapshot(){
    const files={};
    const walk=(dir,prefix='')=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const absolute=path.join(dir,entry.name),key=prefix+entry.name;
      if(entry.isDirectory())walk(absolute,key+'/');
      else if(entry.isFile()){const bytes=fs.readFileSync(absolute);files[key]={sha256:digest(bytes),mode:fs.statSync(absolute).mode&0o777,text:bytes.toString('utf8')};}
      else files[key]={link:fs.readlinkSync(absolute)};
    }};
    walk(this.home);
    return {manifest:fs.existsSync(this.file)?fs.readFileSync(this.file,'utf8'):null,homeFiles:files,lockExists:fs.existsSync(this.lock)};
  }
  env(hook){return {PATH:process.env.PATH,LANG:'en_US.UTF-8',TMPDIR:this.temp,TEMP:this.temp,TMP:this.temp,ARS_TEST_HOME:this.home,NODE_OPTIONS:'--import='+JSON.stringify(pathToFileURL(this.preload).href),...(hook?{ARS_CLI_HOOK:JSON.stringify(hook)}:{})};}
  command(args){return [process.execPath,path.join(this.root,'bin/ars.mjs'),...args];}
  run(args,status=0){
    const command=this.command(args),before=this.snapshot();
    const r=spawnSync(command[0],command.slice(1),{cwd:this.root,env:this.env(),encoding:'utf8',timeout:15000});
    const event={action:'command',command,expectedStatus:status,status:r.status,signal:r.signal,stdout:r.stdout,stderr:r.stderr,error:r.error?.message,before,after:this.snapshot()};this.events.push(event);
    assert.equal(r.status,status,JSON.stringify({command,status:r.status,stderr:r.stderr,error:r.error?.message}));
    return {text:r.stdout,error:r.stderr,json:r.stdout.trim()?JSON.parse(r.stdout):null};
  }
  check(label,fn){try{fn();this.events.push({action:'assertion',label,ok:true});}catch(e){this.events.push({action:'assertion',label,ok:false,error:e.message});throw e;}}
  config(){return JSON.parse(fs.readFileSync(this.file,'utf8'));}
  writeConfig(config){fs.writeFileSync(this.file,JSON.stringify(config,null,2)+'\n');this.events.push({action:'fixture-edit-manifest',after:this.snapshot()});}
  setup(clients=['qoder-cn']){
    this.run(['init']);
    const config=this.config();
    config.skills={'demo-skill':'fixtures/demo-skill'};
    config.servers={alpha:{command:'fixture-server-never-executed',args:['v1']},beta:{command:'fixture-server-never-executed',args:['beta']}};
    for(const id of clients)config.clients[id]={skills:[],mcp:[],mcpFile:'native/'+id+(id==='codex'?'.toml':id==='dsh'?'.yml':'.jsonc'),...(id!=='dsh'?{skillsDir:'skills/'+id}:{})};
    fs.mkdirSync(path.join(this.root,'fixtures/demo-skill'),{recursive:true});
    fs.writeFileSync(path.join(this.root,'fixtures/demo-skill/SKILL.md'),'---\nname: demo-skill\ndescription: Synthetic CLI fixture\n---\nVersion one.\n');
    this.writeConfig(config);
  }
  target(client='qoder-cn'){return path.join(this.home,this.config().clients[client].mcpFile);}
  skill(client='qoder-cn'){return path.join(this.home,'skills',client,'demo-skill');}
  native(client,text){const p=this.target(client);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);this.events.push({action:'fixture-edit-native',client,after:this.snapshot()});}
  async paused(args,when,target){
    const id=this.children.length,ready=path.join(this.base,'ready-'+id),release=path.join(this.base,'release-'+id);
    const command=this.command(args),before=this.snapshot();
    const child=spawn(command[0],command.slice(1),{cwd:this.root,env:this.env({when,target:path.resolve(target),ready,release}),stdio:['ignore','pipe','pipe']});
    const item={child,ready,release,done:false,command,before,stdout:'',stderr:''};this.children.push(item);
    child.stdout.on('data',v=>{item.stdout+=v;});child.stderr.on('data',v=>{item.stderr+=v;});
    item.finished=new Promise(resolve=>{child.on('error',e=>{item.error=e.message;});child.on('close',(status,signal)=>{item.done=true;item.status=status;item.signal=signal;resolve();});});
    const start=Date.now();
    while(!fs.existsSync(ready)){
      if(item.done)throw Error('CLI exited before barrier: '+item.stderr);
      if(Date.now()-start>10000){child.kill('SIGKILL');await item.finished;throw Error('CLI did not reach barrier');}
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    this.events.push({action:'barrier',command,pid:child.pid,hook:{when,target},before,paused:this.snapshot()});return item;
  }
  async finish(item,kill=false){
    if(kill){assert(item.child.kill('SIGKILL'));}else fs.writeFileSync(item.release,'resume');
    await item.finished;
    this.events.push({action:kill?'kill-cli':'resume-cli',command:item.command,pid:item.child.pid,status:item.status,signal:item.signal,stdout:item.stdout,stderr:item.stderr,after:this.snapshot()});
    if(kill)assert.equal(item.signal,'SIGKILL');else assert.equal(item.status,0,item.stderr);
  }
  removeConfirmedStaleLock(item){assert(item.done&&item.signal==='SIGKILL');assert(fs.existsSync(this.lock));fs.rmdirSync(this.lock);this.events.push({action:'remove-fixture-stale-lock-after-confirmed-exit',pid:item.child.pid,after:this.snapshot()});}
  async close(error){
    for(const item of this.children)if(!item.done){item.child.kill('SIGKILL');await item.finished;}
    const report={name:this.name,ok:!error,error:error?.stack,final:this.snapshot(),events:this.events};
    const destination=process.env.ARS_CLI_EVIDENCE_DIR;
    if(destination){fs.mkdirSync(destination,{recursive:true});fs.writeFileSync(path.join(destination,this.name+'.json'),JSON.stringify(report,null,2)+'\n');}
    fs.rmSync(this.base,{recursive:true,force:true});
  }
}
