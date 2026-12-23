// node docs/audits/mcp/evidence/probe.cjs (from repository root)
const {spawn}=require('node:child_process'), http=require('node:http'), fs=require('node:fs')
const tools=require('./catalog.json')
const server=http.createServer((req,res)=>{
 req.resume()
 res.end(JSON.stringify({jsonrpc:'2.0',id:1,result:{tools}}))
})
server.listen(0,'127.0.0.1',async()=>{
 const results={}
 try {
 for(const modern of [false,true]){
 const cp=spawn(process.execPath,['resources/mcp-bridge/oxespace-mcp.cjs','--allowed-tools','["oxespace_tools_enable"]','--enableable-groups','{"app":["oxespace_git"]}'],{env:{OXESPACE_MCP_PORT:String(server.address().port),OXESPACE_MCP_TOKEN:'fixture',SystemRoot:process.env.SystemRoot??''}})
 const lines=require('node:readline').createInterface({input:cp.stdout})
 const log=results[modern?'modern':'legacy']=[]
 const guard=setTimeout(()=>cp.kill(),5000)
 let resolve,id=0
 lines.on('line',s=>{const x=JSON.parse(s);log.push(x.result?.tools?{id:x.id,names:x.result.tools.map(t=>t.name)}:x);if(x.id===id)resolve()})
 const ask=(method,params={})=>new Promise(r=>{resolve=r;cp.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')})
 cp.once('exit',()=>{clearTimeout(guard);if(!cp.stdin.writableEnded)process.exitCode=1})
 if(modern) await ask('server/discover',{_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}})
 else {
 await ask('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}})
 cp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
 await ask('tools/list')
 await ask('tools/call',{name:'oxespace_tools_enable',arguments:{group:'app'}})
 await ask('tools/list')
 }
 cp.stdin.end()
 }
 fs.writeFileSync(__dirname+'/probe.json',JSON.stringify(results,null,2)+'\n')
 }finally{server.close()}
})
