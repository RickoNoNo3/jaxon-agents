import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import readline from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';

const commit = '878b3502c099353794b306c47e7c01f84b3e3bb2';
const build = '25d4657d6a977ce54a6f5024d92ee2d8639056b0027f5b393a15defdec846c17';
const expectedSha = 'e2086177112a859a8fe75d1542dc5634522cf8cd68760c73ce60411f0b74bb00';
const win=process.platform==='win32';
const nativeHelper=new URL('./xp-windows.ps1',import.meta.url);
const systemRoot=process.env.SystemRoot??process.env.SYSTEMROOT;
const nativeTemp=tmpdir();
if(win)assert(systemRoot&&process.env.ComSpec,'Need SystemRoot and ComSpec');
const ps=win?path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):null;
const tar=win?path.join(systemRoot,'System32','tar.exe'):'tar';
const comparePath=(a,b)=>win ? a.toLowerCase()===b.toLowerCase() : a===b;
const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const m = /^--([a-z0-9-]+)=(.+)$/.exec(a); assert(m, `Expected --name=value: ${a}`); return [m[1], m[2]];
}));
for(const k of ['tgz','source','temp-parent','cache','nodedir','next-tgz','early-tgz','hang-tgz','disposable-node']) if(args[k])args[k]=path.resolve(args[k]);
const checks = ['XP1','XP2','XP3','XP4','XP5','XP6','XP7','XP8','XP9'];
assert(!args.only,'Diagnostic entry fixes scope to XP1 and XP7 pin drift');
const runOnly = new Set(['XP1','XP7']);
assert([...runOnly].every(x => checks.includes(x)), 'Unknown XP in --only');
const artifact = path.resolve(args.tgz ?? 'missing.tgz');
const digest = (b,alg='sha256') => createHash(alg).update(b).digest('hex');
assert.equal(args.sha256,expectedSha,'Expected the fixed X2 Linux artifact digest');
const artifactBytes=await fs.readFile(artifact);
assert.equal(digest(artifactBytes), args.sha256, 'Artifact differs from Linux build job');
const record = { diagnosticOnly:true, commit, build, artifactSha256: args.sha256, artifactSha512:digest(artifactBytes,'sha512'), node: process.version, platform: process.platform, arch: process.arch, assertions: [] };
assert(['linux','darwin','win32'].includes(process.platform));
if(!win)assert(process.getuid() !== 0, 'Run as a normal runner user');
process.umask(0o077);
// Darwin needs a physically short HOME for sockaddr_un. Never create a sandbox in the checkout.
const parent = await fs.realpath(args['temp-parent'] ?? (win?nativeTemp:'/tmp'));
for (let p=parent;;p=path.dirname(p)) {
  await fs.lstat(path.join(p,'.git')).then(() => { throw Error(`Sandbox ancestor contains .git: ${p}`); }, e => { if(e.code!=='ENOENT') throw e; });
  if (path.dirname(p)===p) break;
}
const root = await fs.mkdtemp(path.join(parent,'jxp.'));
record.root=root;
const mkdir = p => fs.mkdir(p,{recursive:true,mode:0o700});
const report = path.join(root,'report'); await mkdir(report);
const file = (...p) => path.join(...p);
const get = p => fs.readFile(p,'utf8').then(JSON.parse);
const save = (p,o) => fs.writeFile(p,JSON.stringify(o,null,2)+'\n',{mode:0o600});
const statMode = async p => (await fs.lstat(p)).mode & 0o777;
const inherited = Object.fromEntries(['PATH','LANG','LC_ALL','CI',...(win?['SystemRoot','WINDIR','ComSpec','PATHEXT','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramW6432']:[])].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const env = {...inherited, CI:'1', PATH:`${path.dirname(process.execPath)}${path.delimiter}${inherited.PATH ?? '/usr/bin:/bin'}`, HOME:file(root,'h'), USERPROFILE:file(root,'h'), XDG_RUNTIME_DIR:file(root,'r'), XDG_CACHE_HOME:file(root,'xc'), XDG_CONFIG_HOME:file(root,'xf'), XDG_DATA_HOME:file(root,'xd'), XDG_STATE_HOME:file(root,'xs'), TMPDIR:file(root,'tmp'), npm_config_cache:file(root,'npm'), npm_config_userconfig:file(root,'user.npmrc'), npm_config_globalconfig:file(root,'global.npmrc'), npm_config_update_notifier:'false', npm_config_audit:'false', npm_config_fund:'false', npm_config_offline:'true', JAXON_OPEN_BROWSER:'0'};
if(win)Object.assign(env,{LOCALAPPDATA:file(root,'local'),APPDATA:file(root,'roaming'),TEMP:env.TMPDIR,TMP:env.TMPDIR});
await Promise.all(['h','r','xc','xf','xd','xs','tmp','npm',...(win?['local','roaming']:[])].map(d=>mkdir(file(root,d))));
await Promise.all(['user.npmrc','global.npmrc'].map(d=>fs.writeFile(file(root,d),'')));
if (args.nodedir) env.npm_config_nodedir=path.resolve(args.nodedir);
// Imported release modules must also see the disposable HOME and XDG.
for (const k of Object.keys(process.env)) delete process.env[k];
Object.assign(process.env,env);
process.chdir(root);
const exec = promisify(execFile);
const since=Date.now();
const diagnostic={events:[],snapshots:[]};
const event=(type,detail={})=>{if(diagnostic.events.length<250)diagnostic.events.push({ms:Date.now()-since,type,...detail});};
const classify=text=>{
  const s=String(text??'');const tags=[];
  const rules={npmCi:/RELEASE_INSTALL_FAILED: npm ci|\bnpm\s+(?:verbose\s+title\s+)?ci\b|verbose title npm ci/i,offlineMiss:/ENOTCACHED|cache mode is ['\"]only-if-cached/i,missingFile:/ENOENT/,accessDenied:/EACCES|EPERM|UnauthorizedAccessException|Access is denied/i,lock:/LOCK_BUSY|EADDRINUSE/,pipe:/ECONNREFUSED|EPIPE|ECONNRESET|IPC_AUTH_FAILED|invalid server proof|server authentication timed out/,version:/NODE_RUNTIME_(?:CHANGED|INCOMPATIBLE)/,preflight:/preflight_failed|PTY preflight|ConPTY/i,headers:/headers_unavailable|node-gyp/i,dependencies:/dependency_verify_failed|ERESOLVE|EUSAGE|EBADPLATFORM/,integrity:/EINTEGRITY|RELEASE_VERIFY_FAILED/,bootstrap:/RELEASE_INSTALL_FAILED/,stdin:/Non-JSON data|ERR_STREAM|stdin/i,timeout:/\btimeout|timed out/i,daemonConnection:/Could not connect to jaxon-agents daemon/i,registry:/Ignoring invalid child registration|Could not read child registrations/,schema:/STATE_SCHEMA_UNSUPPORTED|DATA_ROOT_INVALID/,commandMissing:/not recognized|command not found|MODULE_NOT_FOUND/i};
  for(const [k,re] of Object.entries(rules))if(re.test(s))tags.push(k);
  return s.length?tags.length?tags:['unclassified']:[];
};
const run = async (cmd,av=[],{cwd=root,env:e=env,timeout=45_000}={}) => {
  const kind=cmd===ps?'powershell':av[0]?.endsWith('npm-cli.js')||cmd==='npm'?'npm':av[0]?.endsWith('launcher.js')?(comparePath(cmd,process.execPath)?'runner-node-launcher':'copied-node-launcher'):null;
  if(kind)event('command_start',{kind,instance:path.basename(e.JAXON_HOME??cwd),offline:e.npm_config_offline==='true',explicitHeaders:Boolean(e.npm_config_nodedir)});
  try { const x=await exec(cmd,av,{cwd,env:e,timeout,maxBuffer:4*1024*1024});if(kind)event('command_complete',{kind,code:0,stdoutBytes:Buffer.byteLength(x.stdout),stderrCategories:classify(x.stderr)});return {...x,code:0}; }
  catch(x){if(kind)event('command_complete',{kind,failed:true,timedOut:Boolean(x.killed),stdoutBytes:Buffer.byteLength(x.stdout??''),stderrCategories:classify(x.stderr)});return {code:x.code,signal:x.signal,stdout:x.stdout??'',stderr:x.stderr??'',message:x.message};}
};
const ok = async (...a) => { const x=await run(...a); assert.equal(x.code,0,`Command failed; stderr categories=${classify(x.stderr).join(',')}; stdout categories=${classify(x.stdout).join(',')}`);return x.stdout; };
const powershell = (...av)=>ok(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',fileURLToPath(nativeHelper),...av]);
const acl = async(p)=>JSON.parse(await powershell('Inspect',p));
const npmCli=win?file(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'):null;
if(win){await fs.access(npmCli);await powershell('Private',root);}
const npm = (av,options)=>win?ok(process.execPath,[npmCli,...av],options):ok('npm',av,options);
const within = async (what,test,t=22_000) => { const until=Date.now()+t; while(Date.now()<until){try{const x=await test(); if(x)return x;}catch(e){if(!['ENOENT','ESRCH','ECONNREFUSED'].includes(e.code))throw e;} await sleep(75);}throw Error(`Timeout: ${what}`); };
const identity = async pid => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (process.platform==='linux') {try { const s=(await fs.readFile(`/proc/${pid}/stat`,'utf8')).split(') ').at(-1).split(/\s+/);return /^([ZX])$/.test(s[0])?undefined:s[19]; } catch(e){if(e.code!=='ENOENT')throw e;} }
  else if(win){const x=(await powershell('Identity',String(pid))).trim();return x||undefined;}
  else { const x=await run('/bin/ps',['-p',String(pid),'-o','stat=','-o','lstart=']); const s=x.stdout.trim(); if(x.code===0 && s && !s.startsWith('Z'))return s.slice(s.indexOf(' ')).trim(); }
};
const roots=new Set(); const tracked=new Map(); const procSet=new Set();
const stateDirs=async p=>fs.readdir(p,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
async function logSummary(p){
  try{const fd=await fs.open(p,'r');try{const st=await fd.stat();const b=Buffer.alloc(Math.min(131072,st.size));const {bytesRead}=await fd.read(b,0,b.length,st.size-b.length);return {bytes:st.size,categories:classify(b.subarray(0,bytesRead).toString('utf8'))};}finally{await fd.close();}}catch(e){return {available:false,notFound:e.code==='ENOENT'};}
}
async function sample(phase){
 const states=[];
 for(const d of roots){const r=file(d,'runtime'), s=file(d,'state');const getMaybe=async p=>get(p).catch(()=>null);const safeId=x=>typeof x==='string'&&/^[0-9][a-zA-Z0-9.+-]{4,150}-abi\d+$/.test(x)?x:null;
  const current=await getMaybe(file(r,'current.json')), info=await getMaybe(file(s,'daemon.json'));const boots=await getMaybe(file(r,'boots.json'));const installations=[];
  for(const n of (await stateDirs(file(r,'logs'))).filter(f=>f.isFile()&&/^install-[a-f0-9-]+\.log$/.test(f.name)).slice(-12))installations.push(await logSummary(file(r,'logs',n.name)));
  states.push({instance:path.basename(d),current:safeId(current?.release),daemon:{pid:Number.isSafeInteger(info?.pid)?info.pid:null,release:safeId(info?.release)},bootCount:Array.isArray(boots)?boots.length:null,stagingCount:(await stateDirs(file(r,'staging'))).length,installations,daemonLog:await logSummary(file(s,'logs','daemon.log'))});
 }
 const npmLogs=[]; for(const x of (await stateDirs(file(env.npm_config_cache,'_logs'))).filter(f=>f.isFile()&&/^[0-9TZ_.-]+-debug-\d+\.log$/.test(f.name)).sort((a,b)=>a.name.localeCompare(b.name)).slice(-15))npmLogs.push(await logSummary(file(env.npm_config_cache,'_logs',x.name)));
 if(diagnostic.snapshots.length<100)diagnostic.snapshots.push({ms:Date.now()-since,phase,states,npmLogs});
 await save(file(report,'diagnostic.json'),diagnostic);
}
let sampling=Promise.resolve(), sampleBusy=false;
const capture=phase=>{if(sampleBusy)return sampling;sampleBusy=true;sampling=sample(phase).catch(e=>event('diagnostic_snapshot_error',{categories:classify(e.message)})).finally(()=>{sampleBusy=false;});return sampling;};
const timer=setInterval(()=>void capture('periodic'),4000);timer.unref();
const ownedPid=async(pid,command)=>{
  const birth=await identity(pid); assert(birth,`PID ${pid} is not live`);
  if(command){const cmd=win?(await powershell('Command',String(pid))).trim():process.platform==='linux'?(await fs.readFile(`/proc/${pid}/cmdline`,'utf8')).split('\0').join(' '):(await ok('/bin/ps',['-ww','-p',String(pid),'-o','command=']));assert(win?cmd.replaceAll('/','\\').toLowerCase().includes(command.toLowerCase()):cmd.includes(command),`PID ${pid} is not the sandbox daemon`);}
  tracked.set(pid,birth); return birth;
};
async function killOwned(pid,sig='SIGKILL') { const birth=tracked.get(pid); if(birth && birth===await identity(pid)) { try{if(win){assert.equal(sig,'SIGKILL');const x=await run(file(systemRoot,'System32','taskkill.exe'),['/PID',String(pid),'/F']);if(x.code)assert.notEqual(await identity(pid),birth,x.stderr);}else process.kill(pid,sig);}catch(e){if(e.code!=='ESRCH')throw e;} } }
function child(cmd,av,e=env,cwd=root) { const p=spawn(cmd,av,{cwd,env:e,stdio:['pipe','pipe','pipe']});procSet.add(p);p.once('exit',()=>procSet.delete(p));return p; }
const names='agent_create agent_delete agent_duplicate agent_get agent_list agent_test agent_update ask_jaxon board_clear board_read board_write connection_list service_status session_close session_interrupt session_list session_read session_reply session_send session_start station_create station_delete station_get station_search station_update'.split(' ').sort();
function mcp(launcher,e,cwd=root) {
  const proc=child(process.execPath,[launcher],e,cwd); let id=0, stderr='';const pending=new Map(); const events=[];
  const context=path.basename(e.JAXON_HOME??cwd);
  proc.once('spawn',()=>event('relay_spawn',{context,pid:proc.pid}));
  proc.stderr.on('data',d=>{stderr=(stderr+d).slice(-8192);event('relay_stderr',{context,bytes:d.length,categories:classify(d)});});
  proc.stdin.on('error',e=>event('relay_stdin_error',{context,categories:classify(e.message)}));
  proc.stdout.on('data',d=>event('relay_stdout',{context,bytes:d.length}));
  const stop=err=>{for(const f of pending.values()){clearTimeout(f.timer);f.reject(err);}pending.clear();};
  proc.on('error',stop);proc.on('exit',(code,signal)=>{event('relay_exit',{context,code,signal});stop(Error(`relay exited ${code}; categories=${classify(stderr).join(',')}`));});
  readline.createInterface({input:proc.stdout}).on('line',line=>{let x;try{x=JSON.parse(line);}catch{stop(Error('Non-JSON data on relay stdout'));return;} if(!Object.hasOwn(x,'id')){events.push(x);return;} const f=pending.get(x.id);if(!f)return;pending.delete(x.id);clearTimeout(f.timer); if(x.error)f.reject(Error(JSON.stringify(x.error)));else f.resolve(x.result);});
  const send=x=>{event('rpc_write',{context,method:x.method});return proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n',e=>event('rpc_write_complete',{context,method:x.method,ok:!e}));};
  const rpc=(method,params={})=>new Promise((resolve,reject)=>{const i=++id; const timer=setTimeout(()=>{pending.delete(i);event('rpc_timeout',{context,method,categories:classify(stderr)});reject(Error(`RPC ${method} timeout; stderr categories=${classify(stderr).join(',')}`));},90_000);pending.set(i,{resolve,reject,timer});send({id:i,method,params});});
  const init=async()=>{await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'xp-probe',version:'1'}});send({method:'notifications/initialized'});};
  return {rpc,init,events,close:()=>proc.stdin.end(), op:async(name,arguments_={})=>{const x=await rpc('tools/call',{name,arguments:arguments_});assert(!x.isError,JSON.stringify(x));return x.structuredContent;}};
}
async function extractMember(tgz,member) { return ok(tar,['-xOf',tgz,`package/${member}`]); }
async function prefetch(lock,manifest){
  if(args.prefetch!=='yes')return;
  const pre=file(root,'prefetch');await mkdir(pre);
  await fs.writeFile(file(pre,'package.json'),manifest);await fs.writeFile(file(pre,'package-lock.json'),lock);
  await npm(['ci','--include=dev','--force','--ignore-scripts','--no-audit','--no-fund','--no-update-notifier'],{cwd:pre,env:{...env,npm_config_offline:'false'},timeout:160_000});
}
const versionDirectory = (r,id)=> { assert.match(id,/^[0-9][0-9A-Za-z.+-]*-(linux|darwin|win32)-[a-z0-9]+-abi[0-9]+$/);return file(r,'runtime','releases',id); };
const makeInstance = async (label,tgz=artifact,extra={})=>{
  const data=file(root,label), prefix=file(root,'p-'+label);await mkdir(data);if(win)await powershell('Private',data);roots.add(data);
  await save(file(data,'config.json'),{update:{mode:'off'},activity:{topics:'off',background:'off'}});
  const e={...env,JAXON_HOME:data,...extra};
  await npm(['install','--global','--offline','--force','--ignore-scripts','--no-audit','--no-fund','--prefix',prefix,tgz],{env:e,timeout:50_000});
  const launcher=file(prefix,...(win?[]:['lib']),'node_modules','jaxon-agents','dist','launcher.js');await fs.access(launcher,constants.R_OK);
  const cli=(...a)=>ok(process.execPath,[launcher,...a],{env:e,timeout:180_000});
  const info=()=>get(file(data,'state','daemon.json'));
  const release=()=>get(file(data,'runtime','current.json'));
  const remember=async(observed)=>{const x=observed??await info(), current=await release();if(observed)assert.equal(x.release,current.release,'Daemon metadata no longer matches current');await ownedPid(x.pid,file(versionDirectory(data,current.release),'dist','daemon','main.js')); return x;};
  const init=async()=>{const m=mcp(launcher,e); try{await m.init();await remember();return m;}catch(err){m.close();throw err;}};
  return {data,e,info,release,remember,init,launcher,cli, state:file(data,'state'),runtime:file(data,'runtime')};
};
async function withFixture(name,fn) { const r=await makeInstance(name);try{return await fn(r);}finally{try{const x=await r.remember();await killOwned(x.pid);}catch{}} }
async function step(xp, part, fn) {
  if(!runOnly.has(xp)||(xp==='XP7'&&part!=='Node pin drift fail closed'))return;
  event('begin_case',{xp,part});
  try { const detail=await fn(); record.assertions.push({xp,part,status: detail?.status ?? 'PASS',detail:detail?.status ? detail.detail : detail}); }
  catch(e){record.assertions.push({xp,part,status:'FAIL',detail:'Original assertion failed; see categorized diagnostic.json',categories:classify(e.message)});}
  await capture(xp+' completed');
  console.log(JSON.stringify(record.assertions.at(-1)));await save(file(report,'result.json'),record);
}
const skip=detail=>({status:'NOT_RUN',detail});

const mock = createServer(async(req,res)=>{
  if(req.method!=='POST' || req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
  let s='';for await(const b of req)s+=b;const q=JSON.parse(s);const u=q.messages.filter(x=>x.role==='user').at(-1);const marker=JSON.stringify(u).match(/XP_(?:BASE|HOLD|STEER|CRASH)/)?.[0]??'PROBE';
  const meta={id:'chatcmpl-xp',created:1700000000,model:q.model}; const answer='ANSWER_'+marker;
  if(!q.stream){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({...meta,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:answer},finish_reason:'stop'}],usage:{prompt_tokens:8,completion_tokens:3,total_tokens:11}}));return;}
  res.writeHead(200,{'content-type':'text/event-stream'});const emit=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({...meta,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})+'\n\n');
  emit({role:'assistant',content:answer});hits.add(marker);
  const finish=()=>{ emit({},'stop');res.end('data: [DONE]\n\n'); };
  if(marker==='XP_HOLD'||marker==='XP_CRASH'){
    holds.set(marker,finish);res.once('close',()=>{if(holds.get(marker)===finish)holds.delete(marker);});return;
  }
  finish();
});
const hits=new Set(), holds=new Map();
const http=async(url,method='GET',payload)=>{const r=await fetch(url,{method,signal:AbortSignal.timeout(10_000),...(payload?{body:JSON.stringify(payload),headers:{'Content-Type':'application/json',Origin:new URL(url).origin}}:{})});assert(r.ok,`${url}: HTTP ${r.status}`);return r;};
async function preset(m) {
  const base=new URL((await m.op('service_status')).console_url);assert.equal(base.hostname,'127.0.0.1');
  const ui=async(name,params)=>{const x=await (await http(new URL('/api/op',base),'POST',{name,params})).json();assert(x.ok,JSON.stringify(x));return x.result;};
  const flow=await ui('connection_create',{provider:'xp-fixture',method:'api_key',label:'xp-fixture',custom:true,customKey:'inert-xp-test-key',protocol:'openai',baseUrl:`http://127.0.0.1:${mock.address().port}/v1`,modelId:'mock-local'});
  const conn=await within('loopback fixture credential',async()=> (await ui('login_flow_get',{flow_id:flow.flow_id})).connection_id);
  await m.op('agent_create',{name:'XPFixture',description:'isolated probe',connection:conn,tools:[]});assert.equal((await m.op('agent_test',{name:'XPFixture',wait_ms:30_000})).readiness,'ready');
}
const work=file(root,'work');await mkdir(work);
const symlinkReady=async()=>{if(!win)return;const target=file(work,'link-target');await fs.writeFile(target,'xp');try{await fs.symlink(target,file(work,'link-test'),'file');assert.equal(await fs.readFile(file(work,'link-test'),'utf8'),'xp');}catch(e){throw Error(`Windows file symlink prerequisite unavailable: ${e.code??e.message}; enable Developer Mode or provision SeCreateSymbolicLinkPrivilege`);}finally{await fs.unlink(file(work,'link-test')).catch(e=>{if(e.code!=='ENOENT')throw e;});}};
async function pipeRoundTrip(endpoint, fn){
  const socket=net.connect(endpoint);const queue=[];let carry='';let failure;let closed=false;
  socket.setEncoding('utf8');socket.on('data',d=>{carry+=d;let i;while((i=carry.indexOf('\n'))>=0){queue.push(carry.slice(0,i));carry=carry.slice(i+1);}});socket.on('error',e=>{failure=e;});socket.on('close',()=>{closed=true;});
  try{await new Promise((ok,no)=>{const t=setTimeout(()=>no(Error('Pipe connection timeout')),5000);socket.once('connect',()=>{clearTimeout(t);ok();});socket.once('error',e=>{clearTimeout(t);no(e);});});
    return await fn({send:o=>socket.write(JSON.stringify(o)+'\n'),line:()=>within('pipe JSON reply',()=>{if(queue.length)return JSON.parse(queue.shift());if(closed)throw Error('Pipe closed before reply');},6500),rejected:async()=>{await within('authentication denial closed pipe',()=>closed,6500);assert(!queue.length&&!carry,'Unexpected data after rejected authentication');if(failure)assert(['ECONNRESET','EPIPE','EOF'].includes(failure.code));}});
  }finally{socket.destroy();}
}
async function windowsIpc(r,endpoint){
  assert.equal(endpoint,'\\\\.\\pipe\\jaxon-'+digest(path.resolve(r.data).toLowerCase()));
  const tokenFile=file(r.state,'ipc-token'), rights=await acl(tokenFile);assert(rights.protected&&!rights.reparse&&rights.owner===rights.user);
  const rows=rights.rules.filter(x=>x.type==='Allow'&&!x.inheritOnly);assert(rows.length>0&&rows.every(x=>x.sid===rights.user&&!x.inherited)&&rows.some(x=>(x.rights&1)!==0));
  const token=await fs.readFile(tokenFile,'utf8');assert.match(token,/^[a-f0-9]{64}$/);
  const header={type:'control',identity:'agent'};const request={id:'xp-control',op:'service_status',params:{}};
  for(const ipc_token of [undefined,'0'.repeat(64)===token?'1'.repeat(64):'0'.repeat(64)])await pipeRoundTrip(endpoint,async s=>{s.send({...header,ipc_token});s.send(request);await s.rejected();});
  const proofFor=nonce=>createHmac('sha256',token).update('jaxon-ipc-server-v1\0').update(nonce).digest('hex');
  await pipeRoundTrip(endpoint,async s=>{const nonce=randomBytes(32).toString('hex');s.send({type:'ipc_challenge',nonce});assert.equal((await s.line()).proof===proofFor(nonce),true,'Unexpected server HMAC proof');s.send({...header,ipc_token:token});s.send(request);const reply=await s.line();assert.equal(reply.id,request.id);assert.equal(reply.result.runtime.release,(await r.release()).release);});
  // Exercise the shipped client's handshake with an in-memory socket double.
  // No imitation server binds or contacts any pipe; never print token/proof values.
  const {ipcHeader}=await moduleAt(r,'platform/ipc.js');
  for(const valid of [false,true]){
    const fake=new EventEmitter();let sent=0;
    fake.write=line=>{++sent;const h=JSON.parse(line);assert(h.type==='ipc_challenge'&&!Object.hasOwn(h,'ipc_token')&&Object.keys(h).length===2&&/^[a-f0-9]{64}$/.test(h.nonce));const proof=proofFor(h.nonce);queueMicrotask(()=>fake.emit('data',JSON.stringify({proof:valid?proof:(proof[0]==='0'?'1':'0')+proof.slice(1)})+'\n'));};
    if(valid)assert.equal((await ipcHeader(fake,r.state,header)).ipc_token===token,true);
    else await assert.rejects(ipcHeader(fake,r.state,header),/IPC_AUTH_FAILED/);
    assert.equal(sent,1);
  }
  return {pipeFormat:'\\\\.\\pipe\\jaxon-<sha256>',ownerOnlyToken:true,rejectsAbsentAndWrongToken:true,challengePrecedesToken:true};
}
const begin=(m,prompt)=>m.op('session_start',{agent:'XPFixture',workspace:work,prompt});
const read=(m,session_id,extra={})=>m.op('session_read',{session_id,...extra});
const done=(m,id)=>within('Pi turn completion',async()=>{const x=await read(m,id,{wait_ms:700,wait_until:'turn_end'});if(x.status==='failed')throw Error(JSON.stringify(x));return x.status==='idle'?x:null;});

async function childRows(r) {
  const p=file(r.state,'children'); return Promise.all((await fs.readdir(p)).filter(n=>/^\d+-\d+\.json$/.test(n)).map(n=>get(file(p,n))));
}
async function moduleAt(r, name) { const {release}=await r.release();return import(pathToFileURL(file(versionDirectory(r.data,release),'dist',name)).href); }
const snapshot = async (r) => await r.remember();
let primary, relay, infra;
const prepare = async()=> {
  if(!infra)infra=(async()=>{
    const provenance=JSON.parse(await extractMember(artifact,'runtime/provenance.json'));
    const stamp=JSON.parse(await extractMember(artifact,'dist/BUILD_INFO.json'));
    assert.equal(provenance.commit,commit);assert.equal(provenance.tree_dirty,false);assert.equal(stamp.content_hash,build);
    if(args.cache) await fs.cp(file(path.resolve(args.cache),'_cacache'),file(env.npm_config_cache,'_cacache'),{recursive:true});
    await prefetch(await extractMember(artifact,'runtime/runtime-lock.json'),await extractMember(artifact,'runtime/runtime-package.json'));
  })();return infra;
};
async function base(){await prepare();if(!primary){primary=await makeInstance('base');}if(!relay)relay=await primary.init();return [primary,relay];}
try {
  await new Promise((resolve,reject)=>mock.listen(0,'127.0.0.1',resolve).once('error',reject));
  await step('XP1','artifact, offline npm install, bootstrap, headers, tools, native release ID',async()=>{
    const [r,m]=await base();const v=JSON.parse(await r.cli('--version','--json'));
    assert.match(v.release,new RegExp(`^0\\.3\\.0-${build.slice(0,12)}-${process.platform}-${process.arch}-abi${process.versions.modules}$`));
    const marker=await get(file(versionDirectory(r.data,v.release),'.jaxon-release.json'));
    assert.match(marker.native.headers_source,/^(prebuilt|local|user_nodedir)$/);assert.equal(marker.native.node_version,process.versions.node);
    assert.deepEqual((await m.rpc('tools/list')).tools.map(x=>x.name).sort(),names);
    assert.deepEqual((await m.op('agent_list')).agents.map(x=>x.name),['JaXon']);
    return {release:v.release,headersSource:marker.native.headers_source,tools:names.length};
  });
  await step('XP2','concurrent cold callers, one store publication/daemon boot, kill and recreate',async()=>{
    await prepare(); return withFixture('race',async r=>{
      const x=mcp(r.launcher,r.e),y=mcp(r.launcher,r.e);
      try{await Promise.all([x.init(),y.init()]);const [a,b]=await Promise.all([x.op('service_status'),y.op('service_status')]);assert.deepEqual(a.console_url,b.console_url);
        const previous=await r.remember();const boot=await get(file(r.runtime,'boots.json'));assert.equal(boot.length,1);assert.equal(boot[0].pid,previous.pid);
        const current=await r.release();assert.deepEqual(await fs.readdir(file(r.runtime,'releases')),[current.release]);assert.deepEqual(await fs.readdir(file(r.runtime,'staging')),[]);
        const logs=(await fs.readdir(file(r.runtime,'logs'))).filter(n=>n.startsWith('install-'));assert.equal(logs.length,1);
        const l=await moduleAt(r,'launcher.js');const u=await l.acquireRootLock(r.data,'store',0);
        try{await assert.rejects(l.acquireRootLock(r.data,'store',80),{code:'LOCK_BUSY'});}finally{await u();}
        const relock=await l.acquireRootLock(r.data,'store',0);await relock();
        x.close();y.close();await killOwned(previous.pid);
        await within('crashed daemon to terminate',async()=>!await identity(previous.pid));
        const fresh=await r.init();try{const info=await r.remember();assert.notEqual(info.pid,previous.pid);assert.equal((await r.release()).release,current.release);assert.equal((await get(file(r.runtime,'boots.json'))).length,2);return {oldPid:previous.pid,newPid:info.pid,installWriters:logs.length};}finally{fresh.close();}
      }finally{x.close();y.close();}
    });
  });
  await step('XP3',win?'real pipe IPC, token DACL, denial and server HMAC':'real relay and CLI control channel, Unix socket pathname/mode',async()=>{
    const [r,m]=await base();const {platform}=await moduleAt(r,'platform/index.js');
    const endpoint=platform.ipcEndpoint(r.data,r.state,true);
    let transport;
    if(win)transport=await windowsIpc(r,endpoint);
    else {assert((await fs.lstat(endpoint)).isSocket());assert.equal(await statMode(path.dirname(endpoint)),0o700);assert(Buffer.byteLength(endpoint)<= (process.platform==='darwin'?104:108));transport={socketBytes:Buffer.byteLength(endpoint),parentMode:'0700'};}
    const u=JSON.parse(await r.cli('console','--json'));const s=await m.op('service_status');assert.equal(new URL(u.console_url).origin,new URL(s.console_url).origin);
    assert.equal(u.port,(await snapshot(r)).port);
    assert((await m.rpc('resources/list')).resources.some(x=>x.uri==='jaxon://console'));
    const resource=await m.rpc('resources/read',{uri:'jaxon://console'});
    assert.deepEqual(JSON.parse(resource.contents[0].text),u);await http(u.console_url);
    return {...transport,port:u.port};
  });
  if(win)await step('XP4','file symlink prerequisite',symlinkReady);
  await step('XP4','real orphan recovery; registered identity versus stale starttime',async()=>{
    await prepare();return withFixture('crash',async r=>{
      const m=await r.init();let stopper;
      try { await preset(m);hits.delete('XP_CRASH');const {session_id:id}=await begin(m,'XP_CRASH');await within('stream reached fixture',()=>hits.has('XP_CRASH'));
        const {platform}=await moduleAt(r,'platform/index.js');
        const owned=await within('real Pi and MCP child registrations',async()=>{const rows=(await childRows(r)).filter(x=>['pi','interactive-cli-mcp'].includes(x.kind));return rows.some(x=>x.kind==='pi')&&rows.some(x=>x.kind==='interactive-cli-mcp')?rows:null;});
        const meta=await get(file(r.state,'sessions',id,'meta.json'));assert(owned.every(x=>x.instance_id===meta.instance_id));
        for(const x of owned){await ownedPid(x.pid);assert.deepEqual(platform.processIdentity(x.pid),{pid:x.pid,starttime:x.starttime});}
        stopper=child(process.execPath,['-e','setInterval(()=>{},1000)'],{...r.e,MCP_INSTANCE_ID:meta.instance_id});
        const pid=stopper.pid;await ownedPid(pid);const same=platform.processIdentity(pid);assert(same);
        const stale=(BigInt(same.starttime)+999999n).toString();
        const row=file(r.state,'children',`${pid}-${stale}.json`);await save(row,{pid,starttime:stale,kind:'pi',instance_id:meta.instance_id});
        const info=await r.remember();m.close();await killOwned(info.pid);await within('crash observed',async()=>!await identity(info.pid));
        const n=await r.init();try{
          await within('orphan PIDs gone',async()=> (await Promise.all(owned.map(async x=>!platform.processIdentity(x.pid)))).every(Boolean));
          assert.deepEqual(platform.processIdentity(pid),same,'stale registration killed live unrelated fixture');
          assert.equal((await n.op('service_status')).runtime.version,'0.3.0');
          return {orphanKinds:owned.map(x=>x.kind),staleRegistrationDidNotKill:true};
        }finally{n.close();}
      }finally{m.close();if(stopper?.pid)await killOwned(stopper.pid);}
    });
  });
  await step('XP5','unsafe data root, actual sealed release, GC and live lease',async()=>{
    const [r]=await base(); const bad=file(root,'unsafe');await mkdir(bad);if(win){await powershell('Private',bad);await powershell('Unsafe',bad);const a=await acl(bad);assert(a.rules.some(r=>r.sid==='S-1-1-0'&&r.type==='Allow'&&(r.rights&2)!==0));}else await fs.chmod(bad,0o770);
    const x=await run(process.execPath,[r.launcher,'status'],{env:{...r.e,JAXON_HOME:bad}});assert.notEqual(x.code,0);assert.match(x.stderr,/DATA_ROOT_INVALID/);assert.deepEqual(await fs.readdir(bad),[]);
    const {release}=await r.release();const dir=versionDirectory(r.data,release);const marker=file(dir,'.jaxon-release.json');
    if(win){const d=await acl(dir), m=await acl(marker);assert(d.owner===d.user&&m.owner===m.user&&m.readOnly);assert(d.rules.some(x=>x.sid===d.user&&x.type==='Deny'&&!x.inheritOnly&&(x.rights&2)!==0));}
    else {assert.equal(await statMode(dir),0o500);assert.equal(await statMode(marker),0o400);}
    const s=await moduleAt(r,'release/store.js');const gc=file(root,'gc');await mkdir(gc);
    const id=h=>release.replace(/-[a-f0-9]{12}-/,'-'+h.repeat(12)+'-');
    const keep=id('1'),leased=id('2'),stale=id('3');
    for(const n of [keep,leased,stale]){const d=versionDirectory(gc,n);await mkdir(d);await fs.writeFile(file(d,'data'),'inert',{mode:0o400});if(win){const {platform}=await moduleAt(r,'platform/index.js');platform.sealReadOnly(d);}else await fs.chmod(d,0o500);}
    const staging=file(gc,'runtime','staging','unused');await mkdir(staging);const releaseLease=s.acquireLease(gc,leased);
    try{s.collect(gc,[keep]);assert.deepEqual((await fs.readdir(file(gc,'runtime','releases'))).sort(),[keep,leased]);assert.deepEqual(await fs.readdir(path.dirname(staging)),[]);}finally{releaseLease();}
    s.collect(gc,[keep]);assert.deepEqual(await fs.readdir(file(gc,'runtime','releases')),[keep]);return `${win?'sealed DACL/read-only marker':'0500/0400'}; active leases survive; stale and unleased releases and staging are collected`;
  });
  if(win)await step('XP5','NTFS exclusive open defers real GC and retry removes',async()=>{
    const [r]=await base();const {collect}=await moduleAt(r,'release/store.js');const {release}=await r.release();
    const g=file(root,'gc-open'), dir=versionDirectory(g,release), leaf=file(dir,'exclusive.txt');await mkdir(dir);await fs.writeFile(leaf,'held-fixture');
    const f=child(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',fileURLToPath(nativeHelper),'Hold',leaf]);
    let output='';f.stdout.on('data',v=>{output+=v;});
    try{await within('NTFS FileShare.None handle',()=>output.includes('LOCKED'));await assert.rejects(fs.readFile(leaf),e=>['EBUSY','EPERM','EACCES'].includes(e.code));collect(g,[]);assert(await fs.lstat(dir));}
    finally{f.stdin.end();await within('FILE handle released',()=>f.exitCode!==null||f.signalCode!==null);assert.equal(f.exitCode,0);}
    assert.equal(await fs.readFile(leaf,'utf8'),'held-fixture');collect(g,[]);await assert.rejects(fs.lstat(dir),{code:'ENOENT'});return 'FileShare.None prevented read/removal; same release removed after handle closed';
  });
  await step('XP6','mock model / real PTY session / steer retains history',async()=>{
    const [r,m]=await base();await preset(m);const {session_id:id}=await begin(m,'XP_BASE');
    try {const first=await done(m,id);assert.match(JSON.stringify(first.history),/ANSWER_XP_BASE/);
      hits.delete('XP_HOLD');const hold=await m.op('session_send',{session_id:id,prompt:'XP_HOLD'}); await within('held stream',()=>hits.has('XP_HOLD'));
      const steered=await m.op('session_send',{session_id:id,prompt:'XP_STEER',delivery:'steer'});assert.equal(steered.delivery,'steered');
      const end=await done(m,id);const raw=JSON.stringify(end.history);assert(raw.indexOf('ANSWER_XP_BASE')<raw.indexOf('ANSWER_XP_STEER') && raw.indexOf('ANSWER_XP_BASE')>=0);assert(end.turn_outcomes.some(t=>t.turn_id===hold.turn_id&&t.outcome==='aborted'));
      const rows=await childRows(r);for(const x of rows)if(x.kind!=='candidate')await ownedPid(x.pid);
      return 'real Pi streamed baseline response; busy turn aborted by steer; prior history retained';
    }finally{await m.op('session_close',{session_id:id});}
  });
  await step('XP7','sealed release write denial, read-only code, permission restoration',async()=>{
    const [r]=await base(); const {release}=await r.release(); const d=versionDirectory(r.data,release);await assert.rejects(fs.writeFile(file(d,'xp-must-not-write'),'inert',{flag:'wx'}),e=>['EACCES','EPERM'].includes(e.code));
    const {platform}=await moduleAt(r,'platform/index.js');const tree=file(root,'seal');await mkdir(tree);await fs.writeFile(file(tree,'entry'),'inert',{mode:0o600});const mount=file(root,'outside');await fs.writeFile(mount,'safe',{mode:0o600});await fs.symlink(mount,file(tree,'alias'),win?'file':undefined);
    const entry=file(tree,'entry'), alias=file(tree,'alias');const outside=win?await acl(mount):await statMode(mount);
    platform.sealReadOnly(tree);try{
      await assert.rejects(fs.writeFile(entry,'must not write'),e=>['EACCES','EPERM'].includes(e.code));
      if(win){const sealed=await acl(entry);assert(sealed.readOnly&&sealed.rules.some(x=>x.sid===sealed.user&&x.type==='Deny'&&(x.rights&2)!==0));}
      else{assert.equal(await statMode(tree),0o500);assert.equal(await statMode(entry),0o400);}
      assert((await fs.lstat(alias)).isSymbolicLink());assert.equal(await fs.readFile(alias,'utf8'),'safe');assert.deepEqual(win?await acl(mount):await statMode(mount),outside);
    }finally{platform.unsealReadOnly(tree);}
    await fs.writeFile(entry,'writable again');if(!win){assert.equal(await statMode(tree),0o700);assert.equal(await statMode(entry),0o600);}return `${win?'Windows DACL + readonly':'POSIX modes'}; symlink/target unchanged and unseal restores file writes`;
  });
  await step('XP7','T1 successful handoff against a synthetic versioned target',async()=>{
    if(!args['next-tgz']||!args['next-sha256'])return skip('Provide a Linux-built 0.3.1 synthetic replace-edge fixture and digest');
    await prepare(); const next=path.resolve(args['next-tgz']);assert.equal(digest(await fs.readFile(next)),args['next-sha256']);record.nextSha256=args['next-sha256'];
    const nextMeta=JSON.parse(await extractMember(next,'runtime/provenance.json'));assert.equal(nextMeta.version,'0.3.1');
    return withFixture('switch',async r=>{const m=await r.init();try{const from=(await r.release()).release;const old=(await r.remember()).pid;
      const hold=await r.cli('upgrade','--hold','--json');assert(JSON.parse(hold).update.hold);await r.cli('upgrade','--to',next,'--json');assert.equal((await r.release()).release,from);
      await preset(m);const {session_id:id}=await begin(m,'XP_HOLD');await within('live Pi before T1',()=>holds.has('XP_HOLD'));
      try{await r.cli('upgrade','--resume','--json');await within('busy session blocks T1',async()=>{const s=(await m.op('service_status')).runtime.update;return s.state==='waiting_quiet'&&s.waiting_on.some(x=>x.includes(id));});assert.equal((await r.release()).release,from);}
      finally{holds.get('XP_HOLD')?.();}
      const now=await within('T1 commit',async()=>{const x=await r.release();return x.release!==from?x:null;},75_000);
      assert.equal(now.previous,from);assert.match(now.release,/^0\.3\.1-/);
      // current.json commits before the new daemon publishes daemon.json. Never
      // run the live-PID assertion against the retired daemon's metadata.
      const metadata=await within('new daemon metadata after T1 commit',async()=>{
        const x=await r.info();return x.release===now.release&&x.pid!==old?x:null;
      },28_000);
      const x=await r.remember(metadata);assert.notEqual(x.pid,old);
      await within('tools/list_changed',()=>m.events.some(e=>e.method==='notifications/tools/list_changed'));
      const status=await m.op('service_status');assert.equal(status.runtime.version,'0.3.1');assert.equal(status.runtime.release,now.release);assert.equal(status.daemon_instance,x.daemon_instance);
      await m.op('session_close',{session_id:id});return {from,to:now.release,oldPid:old,newPid:x.pid,fixtureCommit:nextMeta.commit,fixtureSha256:args['next-sha256']};
    }finally{m.close();}});
  });
  for(const variant of ['early','hang']) await step('XP7',`T1 candidate ${variant} recovery`,async()=>{
    if(!args[`${variant}-tgz`]||!args[`${variant}-sha256`])return skip(`Supply hashed ${variant} fixture`);
    await prepare(); const next=path.resolve(args[`${variant}-tgz`]);const sha=digest(await fs.readFile(next));assert.equal(sha,args[`${variant}-sha256`]);
    const meta=JSON.parse(await extractMember(next,'runtime/provenance.json'));assert.equal(meta.version,'0.3.1');
    return withFixture('xp7-'+variant,async r=>{const m=await r.init();try{
      const from=(await r.release()).release;const old=(await r.remember()).pid;await r.cli('upgrade','--hold','--json');
      const staged=JSON.parse(await r.cli('upgrade','--to',next,'--json'));assert.equal((await r.release()).release,from);
      await r.cli('upgrade','--resume','--json');
      const failure=await within('watchdog failure entry',async()=>{
        const fd=file(r.runtime,'failed');for(const f of await fs.readdir(fd)){const x=await get(file(fd,f));if(x.release===staged.requested)return x;}
      },115_000);
      assert.match(failure.reason,variant==='early'?/^boot_failed$/:/^handoff_timeout$/);
      assert(path.resolve(failure.log).startsWith(file(r.runtime,'logs')+path.sep));
      assert((await fs.readFile(failure.log,'utf8')).includes(`XP_FIXTURE_${variant.toUpperCase()}`));
      const recovered=await within('same release recovery',async()=>{const x=await r.info();if(x.pid!==old&&x.release===from)return x;},28_000);
      await r.remember(recovered);assert.equal((await r.release()).release,from);const status=await m.op('service_status');assert.equal(status.runtime.release,from);assert.equal(status.daemon_instance,recovered.daemon_instance);
      assert.equal(await fs.access(file(r.runtime,'pending.json')).then(()=>true,()=>false),false);
      return {reason:failure.reason,pid:recovered.pid,fixtureCommit:meta.commit,fixtureSha256:sha};
    }finally{m.close();}});
  });
  await step('XP7','Node pin drift fail closed',async()=>{
    await prepare();const bin=file(root,'pin','bin');await mkdir(bin);const copy=file(bin,win?'node.exe':'node');
    await fs.copyFile(await fs.realpath(args['disposable-node']??process.execPath),copy,constants.COPYFILE_EXCL);await fs.chmod(copy,0o700);
    const check=await run(copy,['-p','JSON.stringify([process.version,process.versions.modules])']);if(check.code!==0)return skip('Copied Node does not run independently on this runner. Provide --disposable-node or a relocatable official Node binary.');assert.deepEqual(JSON.parse(check.stdout),[process.version,process.versions.modules]);
    return withFixture('pin-drift',async r=>{
      const e={...r.e,PATH:bin+path.delimiter+r.e.PATH};
      if(!e.npm_config_nodedir)e.npm_config_nodedir=path.dirname(path.dirname(process.execPath));
      await ok(copy,[r.launcher,'status'],{env:e,timeout:180_000});const saved=await r.release(), info=await r.remember();
      const pin=(await get(file(versionDirectory(r.data,saved.release),'.jaxon-release.json'))).node;assert(comparePath(pin.exec_path,copy),'Unexpected Node pin path');
      const m=await r.init();try{
        if(!win)await fs.rename(copy,copy+'.retired');assert.equal((await m.op('service_status')).runtime.release,saved.release);assert.equal((await r.info()).pid,info.pid);
        m.close();await killOwned(info.pid);await within('pinned daemon exited',async()=>!await identity(info.pid));
        // Windows may hold an image-file sharing lock while the pinned process lives.
        // Remove the private pin after exit; never modify the real runner's Node.
        if(win)await fs.rename(copy,copy+'.retired');
        const cold=await run(process.execPath,[r.launcher,'status'],{env:r.e,timeout:30_000});assert.notEqual(cold.code,0);
        const diagnostic=cold.stderr.match(/\bNODE_RUNTIME_(?:CHANGED|INCOMPATIBLE)\b/)?.[0];assert(diagnostic,cold.stderr);
        assert.deepEqual(await r.release(),saved);assert.equal((await r.info()).pid,info.pid);
        return {diagnostic,detail:'cold launch refused missing pin; current unchanged (XP7 fail-closed, not N11 exact error-code test)',liveMissingPinCovered:!win};
      }finally{m.close();}
    });
  });
  async function sourceCheck() {
    assert(args.source,'--source=<candidate CI checkout> is required');const source=await fs.realpath(args.source);
    const e={...env,GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:env.npm_config_userconfig,GIT_CONFIG_COUNT:'0'};
    const h=(await ok('git',['-C',source,'rev-parse','HEAD'],{env:e})).trim();assert.equal(h,args['source-head']??commit);
    // A test-only workflow commit may wrap the candidate only if the full source/build inputs match.
    if(h!==commit){const delta=await ok('git',['-C',source,'diff','--name-only',commit,h,'--','src','scripts','package.json','package-lock.json','tsconfig.json','tsconfig.build.json','templates','assets','init.sh'],{env:e});assert.equal(delta.trim(),'','Unexpected source change from candidate');}
    return {source,e};
  }
  for(const entry of (win?['scripts/init.mjs']:['scripts/init.mjs','init.sh'])) await step('XP8',`clean archive ${entry} and source daemon health`,async()=>{
    if(!args.source)return skip('Needs read-only --source checkout');await prepare();const {source,e}=await sourceCheck();
    const type=entry.endsWith('.mjs')?'mjs':'shell';const clean=file(root,'source-'+type),archive=file(root,`source-${type}.tar`); await mkdir(clean);
    await ok('git',['-C',source,'archive','--format=tar',`--output=${archive}`,'HEAD'],{env:e});await ok(tar,['-xf',archive,'-C',clean]);
    const local={...env,...(process.platform==='darwin'?{npm_config_force:'true'}:{})}; roots.add(clean);
    const guide=await ok(entry.endsWith('.mjs')?process.execPath:'/bin/sh',[entry],{cwd:clean,env:local,timeout:170_000}); assert.match(guide,/JaXon console:.*127\.0\.0\.1/);
    const state=await get(file(clean,'state','daemon.json'));await ownedPid(state.pid,file(clean,'dist','daemon','main.js'));assert.equal(state.mode,'source');
    await http(`http://127.0.0.1:${state.port}/`);
    if(!win)return {mode:state.mode};
    const m=mcp(file(clean,'dist','launcher.js'),{...local},clean);
    try{
      await m.init();const first=await m.op('service_status');assert.equal(first.daemon_instance,state.daemon_instance);
      const stamp=file(clean,'dist','BUILD_INFO.json'), temp=stamp+'.xp';const old=await get(stamp);await save(temp,{...old,content_hash:digest(old.content_hash+'-xp8-source-restart')});await fs.rename(temp,stamp);
      const fresh=await within('Windows source replacement metadata',async()=>{const x=await get(file(clean,'state','daemon.json'));return x.pid!==state.pid&&x.daemon_instance!==state.daemon_instance&&x.fingerprint!==state.fingerprint&&!x.reexec_at?x:null;},35_000);
      await ownedPid(fresh.pid,file(clean,'dist','daemon','main.js'));await within('old source daemon exits',async()=>!await identity(state.pid));const status=await m.op('service_status');assert.equal(status.daemon_instance,fresh.daemon_instance);
      return {mode:state.mode,oldPid:state.pid,replacementPid:fresh.pid};
    }finally{m.close();}
  });
  await step('XP9','static platform boundary (not full §13)',async()=>{
    if(!win&&process.platform!=='linux')return {status:'NOT_APPLICABLE',detail:'Static X2 probe runs on Linux/Windows'};if(!args.source)return skip('Needs read-only --source checkout');
    const {source,e}=await sourceCheck();const privateScan=file(root,'scan'),tarball=file(root,'scan.tar');await mkdir(privateScan);await ok('git',['-C',source,'archive','--format=tar',`--output=${tarball}`,'HEAD','scripts','src'],{env:e});await ok(tar,['-xf',tarball,'-C',privateScan]);const script=file(privateScan,'scripts','check-platform-boundary.mjs');await ok(process.execPath,[script]);await fs.writeFile(file(privateScan,'src','xp-test-marker.ts'),`export const marker = '/proc/xp';\n`);const neg=await run(process.execPath,[script]);assert.notEqual(neg.code,0);assert.match(neg.stderr,/xp-test-marker\.ts:1/);return 'clean scan passes, private synthetic violation rejected; full §13 not tested';
  });
  // Independent control, never warms XP1 or changes either original verdict.
  event('begin_cold_cli_control');
  try{await prepare();await withFixture('cli-control',async r=>{
    const x=await run(process.execPath,[r.launcher,'status'],{env:r.e,timeout:90_000});
    event('cold_cli_control',{ok:x.code===0,stderrCategories:classify(x.stderr)});await capture('cold CLI status');
    if(x.code!==0)return;
    const p=await r.remember();event('cold_cli_daemon',{pid:p.pid});const m=await r.init();
    try{const q=await m.op('service_status');event('warm_relay_control',{ok:q.daemon_instance===p.daemon_instance});}finally{m.close();}
  });}catch(e){event('control_failed',{categories:classify(e.message)});}
} finally {
  clearInterval(timer);await sampling;await capture('before cleanup');
  relay?.close();
  // Stop owned children before parents. On failures only discover daemons with a
  // command path inside this test root, never by process name or by a global scan.
  for(const r of roots){try{const {pid}=await get(file(r,'state','daemon.json'));let entry=file(r,'dist','daemon','main.js');const c=await get(file(r,'runtime','current.json')).catch(()=>null);if(c)entry=file(versionDirectory(r,c.release),'dist','daemon','main.js'); await ownedPid(pid,entry);}catch{}}
  try{for(const pid of [...tracked.keys()].reverse())await killOwned(pid);}catch(e){record.cleanup=String(e);}
  for(const p of procSet){p.stdin.end();p.kill('SIGTERM');}
  mock.closeAllConnections();mock.close();await sampling;await capture('after cleanup');await save(file(report,'result.json'),record);
  console.log(`XP_DIAGNOSTIC_RESULT=${file(report,'diagnostic.json')}`);
}
console.log(`XP_PROBE_RESULT=${file(report,'result.json')}`);
if(record.cleanup||record.assertions.some(x=>x.status==='FAIL'||((win||args.strict==='yes')&&x.status==='NOT_RUN')))process.exitCode=1;