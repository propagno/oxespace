// Run with FACTORY_BASELINE pointing at an optional archived Factory directory's parent.
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join, basename, dirname, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const root = await mkdtemp(join(tmpdir(),'factory-matrix-'))
const output = join(process.cwd(),'docs','factory-preview','w7')
const before = process.env.FACTORY_BASELINE
const browser = await chromium.launch({ executablePath:process.env.FACTORY_CHROMIUM })
async function bundle(name) {
  const file = join(root,name)
  await build({ entryPoints:['tests/fixtures/factory-preview.tsx'],outfile:file+'.js',bundle:true,jsx:'automatic',
    loader:{'.woff2':'dataurl','.svg':'dataurl'},define:{'import.meta.env.DEV':'false','process.env.NODE_ENV':'"production"'},
    plugins:name==='after'?[]:[{ name:'reference',setup(ctx) {
      ctx.onLoad({filter:/[\\/]components[\\/]Factory[\\/]|factory-preview\.tsx$/},async ({path})=>{
        const entry = path.endsWith('factory-preview.tsx')
        if (entry) return
        return { contents:await readFile(join(before,'Factory',basename(path))),
          loader:path.endsWith('.css')?'local-css':extname(path).slice(1),resolveDir:dirname(path) }
      })
    }}] })
  await writeFile(file+'.html','<meta charset="utf-8"><link rel="stylesheet" href="'+name+'.css"><div id="root"></div><script src="'+name+'.js"></script>')
}
async function open(version,scenario,width,height,lang,mode) {
  const page = await browser.newPage({viewport:{width,height}})
  page.on('pageerror', e=>console.error(e))
  await page.goto(pathToFileURL(join(root,version+'.html')).href+'?'+new URLSearchParams({case:scenario,lang,mode}))
  const entry = page.getByRole('button',{name:'Factory'})
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())))))
  const launch = async () => {
    await entry.waitFor()
    const start = await frame()
    await entry.click()
    await page.getByText(scenario==='proposed'?(lang==='en'?'Review plan':'Revisar plano'):(lang==='en'?'Track':'Acompanhar'),{exact:true}).click()
    await page.locator(scenario==='proposed'?'details':'[data-node]').first().waitFor()
    return Math.round(await frame()-start)
  }
  const cold = await launch()
  const close = async () => {
    const start = await frame()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.listeners.size===0)
    return Math.round(await frame()-start)
  }
  const update = async n => {
    const t = await page.evaluate(n=>{
      const start = performance.now()
      for(let i=0;i<n;i++) {
        window.snapshot.nodes[0].label='node-'+(++window.snapshot.revision)
        for(const notify of window.listeners) notify(window.snapshot)
      }
      return start
    },n)
    await page.waitForFunction(()=>document.querySelector('[data-node] b')?.textContent===window.snapshot.nodes[0].label)
    return Math.round(await frame()-t)
  }
  return {page,cold,launch,update,close}
}
try {
  await mkdir(output,{recursive:true})
  await bundle('after')
  const sizes = [[1440,900],[1280,800],[390,844]]
  if(process.argv.includes('--close-profile')) {
    assert.ok(before)
    await bundle('before')
    const samples = {before:[],after:[]}
    for(let i=0;i<20;i++) for(const version of i%2?['after','before']:['before','after']) {
      const {page,close,launch,update} = await open(version,'failedGate',1440,900,'pt-BR','light')
      await close()
      await launch()
      await update(1)
      await update(100)
      await page.evaluate(()=>{
        const dialog=document.querySelector('[role="dialog"]')
        if(!dialog) throw Error('Expected an open run')
        let t
        const observer=new MutationObserver(()=>{
          if(dialog.isConnected || t===undefined) return
          observer.disconnect()
          const removed=performance.now()-t
          requestAnimationFrame(()=>{window.profile={removed,frame:performance.now()-t}})
        })
        observer.observe(document.body,{childList:true,subtree:true})
        window.addEventListener('keydown',event=>{
          if(event.key==='Escape') t=performance.now()
        },{once:true,capture:true})
      })
      const total=await close()
      await page.waitForFunction(()=>window.profile!==undefined)
      samples[version].push({total,...await page.evaluate(()=>window.profile)})
      await page.close()
    }
    await writeFile(join(output,'close-profile.json'),JSON.stringify(samples,null,2)+'\n')
    for(const [version,rows] of Object.entries(samples)) for(const key of ['removed','frame','total']) {
      const v=rows.map(row=>row[key]).sort((a,b)=>a-b)
      console.log(version,key,(v[9]+v[10])/2,v[18])
    }
  } else if(!process.argv.includes('--bench')) {
    let count = 0
    for(const scenario of ['proposed','failedGate','ciPending','merged','capacity','shaChanged','approvalPending','interrupted','unknown']) {
      for(const [w,h] of sizes) for(const lang of ['pt-BR','en']) for(const mode of ['light','dark']) {
        const {page,close} = await open('after',scenario,w,h,lang,mode)
        const outside = await page.evaluate(()=>[...document.querySelectorAll('[data-node],nav button,h2')].filter(el=>{
          const rect=el.getBoundingClientRect()
          return rect.left<0 || rect.right>innerWidth || el.scrollWidth>el.clientWidth+1
        }).map(el=>el.textContent))
        assert.deepEqual(outside,[],[scenario,w,lang,mode,outside].join(' '))
        if(lang==='pt-BR' && (w===390?mode==='dark':w===1440 && mode==='light') && count<48)
          await page.screenshot({path:join(output,[scenario,w,'overview'].join('-')+'.png')})
        if (w===1280 && lang==='pt-BR' && mode==='light' && ['failedGate','ciPending'].includes(scenario)) {
          for(const scheme of ['xingo','terracota','atalaia','xilogravura']) {
            await page.evaluate(s=>{document.documentElement.dataset.scheme=s},scheme)
            await page.screenshot({path:join(output,[scenario,scheme].join('-')+'.png')})
          }
        }
        if (scenario==='capacity') {
          await page.evaluate(()=>{
            window.snapshot.title+=' · '+window.snapshot.title.repeat(3)
            window.snapshot.nodes[0].label='Worktree-'+('offline-orders-'.repeat(5))
            window.snapshot.revision++
            for(const notify of window.listeners) notify(window.snapshot)
          })
          await page.waitForFunction(()=>[...document.querySelectorAll('h2')].some(el=>el.textContent===window.snapshot.title))
          assert.ok(await page.evaluate(()=>[...document.querySelectorAll('h2,[data-node]')].every(el=>el.scrollWidth<=el.clientWidth+1)))
        }
        await close()
        await page.close()
        count++
      }
      console.log(scenario,count)
    }
    assert.equal(count,108)
  } else {
    assert.ok(before)
    await bundle('before')
    const results = {before:[],after:[]}
    for(let i=0;i<20;i++) for(const version of i%2?['after','before']:['before','after']) {
      const {page,cold,launch,close,update} = await open(version,'failedGate',1440,900,'pt-BR','light')
      if(!i) await page.screenshot({path:join(output,version+'.png')})
      await close()
      results[version].push({cold,warm:await launch(),single:await update(1),burst:await update(100),close:await close()})
      await page.close()
      console.log(version,i+1)
    }
    await writeFile(join(output,'timings.json'),JSON.stringify(results,null,2)+'\n')
    for(const [version,rows] of Object.entries(results)) for(const key of Object.keys(rows[0])) {
      const v=rows.map(row=>row[key]).sort((a,b)=>a-b)
      console.log(version,key,(v[9]+v[10])/2,v[18])
    }
  }
} finally {
  await browser.close()
  await rm(root,{recursive:true})
}
