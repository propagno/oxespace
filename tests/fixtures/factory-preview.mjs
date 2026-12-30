// Isolated renderer. No app profile or real bridge.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createRequire } from 'node:module'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const home = await mkdtemp(join(tmpdir(),'factory-preview-'))
const output = join(process.cwd(),'docs','factory-preview','w7')
await mkdir(output,{recursive:true})
await build({ entryPoints:['tests/fixtures/factory-preview.tsx'],outfile:join(home,'app.js'),
  bundle:true,jsx:'automatic',loader:{'.woff2':'dataurl','.svg':'dataurl'},define:{'import.meta.env.DEV':'false','process.env.NODE_ENV':'"production"'} })
await writeFile(join(home,'index.html'),'<meta charset="utf-8"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script>')
const browser = await chromium.launch({ executablePath:process.env.FACTORY_CHROMIUM })
const require = createRequire(import.meta.url)
try {
  for (const [width,height,lang,mode,scenario] of [[1440,900,'pt-BR','light','failedGate'],[1280,800,'en','dark','ciPending'],[390,844,'pt-BR','dark','failedGate'],[1440,900,'en','light','merged']]) {
    const page = await browser.newPage({viewport:{width,height}})
    page.setDefaultNavigationTimeout(60000)
    page.on('pageerror',e => console.error(e.message))
    await page.goto(pathToFileURL(join(home,'index.html')).href+'?lang='+lang+'&mode='+mode+'&case='+scenario)
    const entry = page.getByRole('button',{name:'Factory'})
    await entry.waitFor()
    const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())))))
    const baseline = await frame()
    const start = Date.now()
    await entry.click()
    await page.getByText(lang==='en'?'Track':'Acompanhar',{exact:true}).click()
    await page.locator('[data-node]').first().waitFor()
    const open = Date.now()-start
    const gate = page.locator('[data-node="local"]')
    const session = await page.context().newCDPSession(page)
    const {nodes} = await session.send('Accessibility.getFullAXTree')
    const controls = nodes.filter(n=>n.role?.value==='button' && !n.ignored).map(n=>n.name?.value)
    const gateName = controls.find(n=>n?.startsWith(lang==='en'?'Local gate':'Gate local'))
    assert.ok(gateName?.includes(scenario==='failedGate'?'3/4':'4/4'))
    assert.ok(gateName.includes(lang==='en'?'Control · Architecture':'Controle · Arquitetura'))
    assert.ok(controls.some(n=>n?.includes(lang==='en'?'Code · Candidate':'Código · Candidato')))
    await session.detach()
    console.log('AX',width,gateName)
    if (scenario==='failedGate') {
      const action=page.getByRole('button',{name:'Ver evidência',exact:true})
      await action.press('Enter')
      await page.getByText(/proof-architecture/).first().waitFor()
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-inspect'))
      await gate.focus()
      await gate.press('Enter')
      await page.getByText(/proof-architecture/).first().waitFor()
    }
    for (const scheme of ['xingo','terracota','atalaia','xilogravura','mandacaru']) {
      await page.evaluate(s => { document.documentElement.dataset.scheme=s },scheme)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true)
    }
    await frame()
    if (scenario==='ciPending') {
      const bounds=await page.getByRole('button',{name:/Copy SHA/}).evaluate(el=>({
        bottom:el.getBoundingClientRect().bottom,limit:el.closest('[role="dialog"]').getBoundingClientRect().bottom
      }))
      assert.ok(bounds.bottom<=bounds.limit,JSON.stringify(bounds))
    }
    await page.screenshot({path:join(output,[scenario,width,lang,mode].join('-')+'.png')})
    if (scenario==='failedGate') {
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.activeElement?.dataset.node === 'local')
    }
    const update = async count => {
      const start = await page.evaluate(n => {
        const start = performance.now()
        for (let i=0;i<n;i++) {
          window.snapshot.revision++
          window.snapshot.nodes[0].label='node-'+window.snapshot.revision
          for (const notify of window.listeners) notify(window.snapshot)
        }
        return start
      },count)
      await page.waitForFunction(() => document.querySelector('[data-node] b')?.textContent===window.snapshot.nodes[0].label)
      return Math.round(await frame()-start)
    }
    const single = await update(1)
    const burst = await update(100)
    const closing = Date.now()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.listeners.size===0)
    console.log({width,lang,mode,baseline:Math.round(baseline),open,single,burst,close:Date.now()-closing})
    await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')})
    await entry.click()
    await page.getByText(lang==='en'?'Track':'Acompanhar',{exact:true}).click()
    await gate.waitFor()
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('[role="dialog"]'), {
        runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}
      })
      return results.violations.map(v => [v.id,v.nodes.slice(0,2).map(n => [n.target,n.failureSummary])])
    })
    assert.deepEqual(violations,[])
    if (width===1280) {
      const toggle=page.locator('[data-expand-dialog]')
      await toggle.click()
      await frame()
      assert.equal(await page.locator('[role="dialog"]').getAttribute('data-expanded'),'true')
      await toggle.click()
      await frame()
      assert.equal(await page.locator('[role="dialog"]').getAttribute('data-expanded'),'false')
      await page.setViewportSize({width:640,height:400})
      await frame()
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-node]')].every(n => n.getBoundingClientRect().right<=innerWidth)),true)
    }
    await gate.press('Space')
    await page.locator('[data-node][aria-pressed="true"]').waitFor()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.activeElement?.dataset.node === 'local')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.listeners.size===0)
    for (let i=0;i<20;i++) {
      await entry.click()
      await page.waitForFunction(() => window.listeners.size===1)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => window.listeners.size===0)
    }
    if(width===1440 && scenario==='failedGate') {
      await entry.click()
      await page.getByText('Acompanhar',{exact:true}).click()
      await gate.waitFor()
      for (const count of [1,4,12]) {
        await page.evaluate(count=>{
          const run = window.snapshot
          const base = run.nodes.find(n=>n.id==='reconnect' || n.id==='check-0')
          const checks = Array.from({length:count},(_,i)=>({...base,id:'check-'+i,label:'Teste '+(i+1),evidenceIds:[]}))
          run.nodes.splice(3,run.gates[0].required,...checks)
          const ids = checks.map(n=>n.id)
          run.nodes.find(n=>n.id==='local').dependsOn=ids
          Object.assign(run.gates[0],{required:count,approved:count,requirementIds:ids,state:'passed'})
          run.revision++
          for(const notify of window.listeners) notify(run)
        },count)
        await page.waitForFunction(n=>document.querySelectorAll('[data-node^="check-"]').length===n,count)
        await frame()
        const overlaps = await page.evaluate(()=>{
          const cards = [...document.querySelectorAll('[data-node]')].map(el=>el.getBoundingClientRect())
          const paths = [...document.querySelectorAll('svg[data-links] path')]
          return paths.filter(p=>{
            const length=p.getTotalLength()
            if(!length) return true
            const matrix=p.getScreenCTM()
            for(let i=1;i<length;i+=2) {
              const {x,y}=p.getPointAtLength(i).matrixTransform(matrix)
              if(cards.some(r=>x>r.left+1 && x<r.right-1 && y>r.top+1 && y<r.bottom-1)) return true
            }
            return false
          }).map(p=>[p.dataset.from,p.dataset.to])
        })
        assert.deepEqual(overlaps,[])
        const positions = () => page.locator('[data-node]').evaluateAll(nodes=>nodes.map(n=>{
          const {x,y}=n.getBoundingClientRect()
          return [x,y]
        }))
        const initial = await positions()
        await page.evaluate(()=>{
          window.snapshot.nodes[3].state='running'
          window.snapshot.revision++
          for(const notify of window.listeners) notify(window.snapshot)
        })
        await page.locator('[data-node="check-0"][data-state="running"]').waitFor()
        await frame()
        assert.deepEqual(await positions(),initial)
        console.log('Geometry',count)
      }
    }
    await page.close()
  }
} finally { await browser.close() }
