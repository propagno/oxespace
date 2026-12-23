// From repository root, Node 22 and installed repository dependencies. Only discovery handlers run.
const fs=require('node:fs'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict')
const {once}=require('node:events'), {spawn}=require('node:child_process'),{createInterface}=require('node:readline')
const {encode}=require('gpt-tokenizer/encoding/o200k_base'),{encode:cl}=require('gpt-tokenizer/encoding/cl100k_base')
const cat=require('./catalog.json'),json=JSON.stringify
const {outputFiles}=require('esbuild').buildSync({
 stdin:{contents:`
 export * from './electron/main/services/conversation/tool-groups'
 export {MCP_TOOL_GROUPS} from './electron/main/services/conversation/thread-mcp'
 export {rankToolCandidates} from './electron/main/mcp-internal/tool-search'
 export {activeTools} from './electron/main/mcp-internal/tool-registry'
 export {boundToolResultWithMeta,DEFAULT_TOOL_OUTPUT_LIMIT} from './electron/main/mcp-internal/tool-result-bound'
 `,resolveDir:process.cwd(),loader:'ts'},
 define:{'import.meta.url':json(require('url').pathToFileURL(process.cwd()+'/electron/main/agent-text.ts').href)},
 bundle:true,write:false,platform:'node',format:'cjs',packages:'external'
})
const mod={exports:{}},now=()=>performance.now()
const init=new Function('require','module','exports','__dirname','__filename',outputFiles[0].text)
let t=now()
init(require,mod,mod.exports,__dirname,__filename)
const api=mod.exports, tools=api.activeTools(), initMs=now()-t
assert.equal(json(tools.map(e=>e.descriptor)),json(cat))
const meta={node:process.version,os:os.platform(),cpu:os.cpus()[0].model,initMs,tok:JSON.parse(fs.readFileSync('node_modules/gpt-tokenizer/package.json')).version}
const profiles={},modes=api.projectToolModes(),groups={}
for(const [g,ts] of Object.entries(api.MCP_TOOL_GROUPS)) for(const n of ts) groups[n]=g
const stats=s=>({B:Buffer.byteLength(s),chars:Array.from(s).length,o:encode(s).length,cl:cl(s).length})
const measure=x=>stats(json(x)),list=a=>({jsonrpc:'2.0',id:2,result:{tools:a}})
for(const provider of ['claude','codex','antigravity','claudeOff','project']){
 const plan=provider==='project'?api.projectMcpJsonPlan(modes):api.sessionToolPlan(provider!=='claudeOff',{ },modes,{provider:provider==='claudeOff'?'claude':provider})
 const arr=cat.filter(d=>plan.tools.includes(d.name))
 profiles[provider]={planned:plan.tools.length,n:arr.length,...measure(list(arr)),names:measure(arr.map(d=>d.name)),missing:plan.tools.filter(n=>!arr.some(d=>d.name===n))}
}
console.log(meta,profiles)
const parts={}
for(const key of ['name','description','inputSchema','outputSchema','meta']){
 const values=cat.map(({name,description,inputSchema,outputSchema,...meta})=>({name,description,inputSchema,outputSchema,meta:Object.keys(meta).length?meta:undefined}[key])).filter(x=>x!==undefined)
 parts[key]={n:values.length,...stats(values.map(v=>json(v)).join(''))}
}
const depth=x=>!x||typeof x!=='object'?0:1+Math.max(0,...Object.values(x).map(depth))
const sum=a=>a.reduce((x,y)=>x+y,0)
const data={meta,profiles,parts,all:measure(list(cat)),arr:measure(cat),names:measure(cat.map(d=>d.name)),params:sum(cat.map(d=>Object.keys(d.inputSchema.properties||{}).length)),required:sum(cat.map(d=>d.inputSchema.required?.length||0)),depth:Math.max(...cat.map(d=>depth(d.inputSchema)))}
console.log(parts,data.all)
const duplicate=(f)=>{const map=new Map; for(const d of cat){const k=f(d);map.set(k,[...map.get(k)||[],d.name])}return [...map.values()].filter(a=>a.length>1)}
data.dupes=duplicate(d=>json(d.inputSchema))
for(const k of ['name','description']){
 const words=d=>new Set(d[k].toLowerCase().split(/[^a-z0-9]+/).filter(w=>w!=='oxespace'&&w.length>=2))
 const pairs=cat.flatMap((x,i)=>cat.slice(i+1).map(y=>{const a=words(x),b=words(y);return {a:x.name,b:y.name,j:[...a].filter(w=>b.has(w)).length/new Set([...a,...b]).size}})).sort((a,b)=>b.j-a.j)
 data[k]={top:pairs.slice(0,10),aboveHalf:pairs.filter(p=>p.j>=.5).length}
}
const tasks=[
 ['git status','git',{action:'status'}],
 ['mostrar diferenças do git','git',{action:'diff'}],
 ['what changed since yesterday?',null],
 ['liste os worktrees','list_worktrees',{}],
 ['delete worktree at demo','remove_worktree',{path:'demo'}],
 ['list agents','list_agents',{}],
 ['delegation status for d1','delegation_status',{taskId:'d1'}],
 ['get work result for w1','work_result',{taskId:'w1'}],
 ['start MCP server demo','mcp_servers_change',{action:'start',serverId:'demo'}],
 ['mostre as conexões de banco','db_connections',{}],
 ['list containers','containers_list',{}],
 ['explain the difference between git and github',null],
 ['obrigado',null],
 ['1. list background jobs','list_background_jobs',{},'A'],
 ['2. get job output for j1','get_job_output',{jobId:'j1'},'A'],
 ['1. git diff summary','git',{action:'diff_summary'},'B'],
 ['2. quality check','quality_check',{},'B'],
 ['3. list ready tasks','tasks',{action:'ready'},'B'],
 ['delete it',null],
 ['read thread t1','thread_read',{threadId:'t1'}],
 ['show Android logcat for emulator','android_logcat_tail',{serial:'emulator'}],
 ['open web preview http://localhost:5000','open_web_preview',{url:'http://localhost:5000'}],
 ['git create branch sample','git_change',{action:'create_branch',name:'sample'}],
 ['list project skills','skills',{action:'list'}]
]
const summary=values=>{const a=values.slice().sort((x,y)=>x-y); return [0.5,0.95].map(p=>+a[Math.ceil(a.length*p)-1].toFixed(4))}
const timed=(fn,n=50)=>{for(let i=0;i<5;i++)fn();let a=[];for(let i=0;i<n;i++){let t=now();fn();a.push(now()-t)}return summary(a)}
function fixture(n,force=[]){
 const base=cat.filter(d=>!force.includes(d.name))
 let out=cat.filter(d=>force.includes(d.name))
 for(let i=0;out.length<n;i++){
 const d=base[i%base.length]
 out.push(i<base.length?d:{...d,name:d.name+'_'+Math.floor(i/base.length)})
 }
 return out
}
const asCandidates=arr=>arr.filter(d=>d.name!=='oxespace_tools_search').map(d=>({...d,source:'internal',server:'oxespace',group:groups[d.name.replace(/_\d+$/,'')]||'discovery'}))
const rank=(c,query,category)=>api.rankToolCandidates(c,{query,category}).items
function select(n,strategy){
 const c=asCandidates(fixture(n,[...new Set(tasks.filter(a=>a[1]).map(a=>'oxespace_'+a[1]))]))
 let top=0,hit=0,fp=0,fn=0,wrong=0,tn=0,calls=0
 const rows=tasks.map(([query,key,args,flow])=>{
 const expected=key?'oxespace_'+key:null
 const category=strategy==='group'&&expected?groups[expected]:undefined
 const search=()=>rank(c,query,category)
 const hits=search(),got=hits[0]?.name||null
 const latency=timed(search,10)
 if(got) calls++
 if(!expected){if(got)fp++;else tn++}
 else if(!got)fn++
 else if(got===expected)top++
 else wrong++
 if(expected&&hits.some(h=>h.name===expected))hit++
 return {query,expected,args,flow,category,got,rank:hits.findIndex(h=>h.name===expected)+1,latency,queryTokens:encode(query).length,itemsTokens:encode(json(hits)).length}
 })
 return {n,strategy,top,hit,fp,fn,tn,wrong,calls,rows}
}
async function run(){
 const ctx={executions:{authenticate:()=>({workspaceId:'demo',owner:{kind:'thread'}})},workspaceServ:{get:()=>undefined,list:()=>[]}}
 const caps=tools[0].handler.bind(null,{},ctx)
 const search=tools.find(e=>e.descriptor.name==='oxespace_tools_search').handler.bind(null,{query:'git diff',includeExternal:false},ctx)
 const capResult=await caps(),searchResult=await search()
 assert(!capResult.isError&& !searchResult.isError,json(searchResult).slice(0,200))
 const log={content:[{type:'text',text:Array.from({length:2500},(_,i)=>'file '+i+' changed by local fixture').join('\n')}]}
 const cut=api.boundToolResultWithMeta(log,api.DEFAULT_TOOL_OUTPUT_LIMIT)
 data.results={caps:measure(capResult),search:measure(searchResult),log:measure(log),cut:measure(cut.result),stats:cut.stats}
 data.handlers={}
 for(const [key,fn] of Object.entries({caps,search})){
 let ms=[];for(let i=0;i<50;i++){let t=now();await fn();ms.push(now()-t)}
 data.handlers[key]=summary(ms)
 }
 data.selection=[]
 for(const n of [25,84,250,1000]) for(const strategy of ['all','group'])data.selection.push(select(n,strategy))
 console.log(data.selection.map(({rows,...r})=>r))
 data.scale=[]
 for(const n of [10,25,50,84,100,250,500,1000]){
 const a=fixture(n),r=list(a),s=json(r),c=asCandidates(a)
 const row={n,...stats(s),names:measure(a.map(d=>d.name)),serialize:timed(()=>json(r)),parse:timed(()=>JSON.parse(s)),lookup:timed(()=>a.find(d=>d.name===a[n-1].name)),map:timed(()=>new Map(a.map(d=>[d.name,d]))),rank:timed(()=>rank(c,'git diff'))}
 if(n>=50) Object.assign(row,await bridge(a))
 console.log(row)
 data.scale.push(row)
 }
 fs.writeFileSync(__dirname+'/benchmark.json',json(data,null,2)+'\n')
}
async function bridge(a){
 let count=0
 const srv=http.createServer((req,res)=>{
 let s='';req.on('data',b=>s+=b); req.on('end',()=>{
 const q=JSON.parse(s);assert.equal(q.method,'tools/list');count++
 res.setHeader('Content-Type','application/json')
 res.end(json({jsonrpc:'2.0',id:q.id,result:{tools:a}}))})
 })
 srv.listen(0,'127.0.0.1');await once(srv,'listening')
 const t=now()
 const child=spawn(process.execPath,['resources/mcp-bridge/oxespace-mcp.cjs'],{windowsHide:true,env:{SystemRoot:process.env.SystemRoot,OXESPACE_MCP_PORT:String(srv.address().port),OXESPACE_MCP_TOKEN:'isolated-demo'}})
 try{
 const pending=new Map
 createInterface({input:child.stdout}).on('line',s=>{const m=JSON.parse(s);pending.get(m.id)(m.result);pending.delete(m.id)})
 let id=0
 const call=(method,params)=>new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>reject(Error('fixture timeout')),10000)
 pending.set(++id,r=>{clearTimeout(timer);resolve(r)})
 child.stdin.write(json({jsonrpc:'2.0',id,method,params})+'\n')
 })
 const hello=await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'audit',version:'1'}})
 const start=now()-t
 data.instructions=stats(hello.instructions)
 child.stdin.write(json({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
 const send=async()=>{const t=now();const r=await call('tools/list');assert.equal(r.tools.length,a.length);return now()-t}
 const cold=await send()
 const mem=process.memoryUsage().rss,cpu=process.cpuUsage()
 const warm=[];for(let i=0;i<30;i++)warm.push(await send())
 const used=process.cpuUsage(cpu)
 const parallel=[];for(let i=0;i<5;i++)parallel.push(...await Promise.all(Array.from({length:4},send)))
 return {start,cold,warm:summary(warm),parallel:summary(parallel),count,cpuMs:(used.user+used.system)/1000,rssDelta:process.memoryUsage().rss-mem}
 }finally{child.stdin.end();srv.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
