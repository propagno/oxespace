const fs = require('node:fs')
const {outputFiles} = require('esbuild').buildSync({
  entryPoints:['electron/main/mcp-internal/tool-registry.ts'],define:{'import.meta.url':JSON.stringify(require('url').pathToFileURL(process.cwd()+'/electron/main/agent-text.ts').href)},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'
})
const mod = {exports:{}}
new Function('require','module','exports','__dirname','__filename',outputFiles[0].text)(require,mod,mod.exports,__dirname,__filename)
const tools = mod.exports.activeTools()
const catalog = tools.map(t=>t.descriptor)
if(new Set(catalog.map(d=>d.name)).size!==catalog.length) throw Error('Duplicate names')
fs.writeFileSync(__dirname+'/catalog.json',JSON.stringify(catalog,null,2)+'\n')
console.log(catalog.map(d=>d.name).join(' '), catalog.length)
module.exports=tools
