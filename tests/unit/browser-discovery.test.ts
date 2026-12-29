import { describe, expect, it } from 'vitest'
import { findTool } from '../../electron/main/mcp-internal/tool-registry'
import { rankToolCandidates, type ToolSearchCandidate } from '../../electron/main/mcp-internal/tool-search'
import { projectToolModes, sessionToolPlan, usesToolSearch } from '../../electron/main/services/conversation/tool-groups'

const internal: ToolSearchCandidate[] = ['oxespace_open_web_preview','oxespace_preview_interact','oxespace_capture_web_preview'].map(name=>{
  const descriptor=findTool(name)!.descriptor
  return {name,server:'oxespace-delegation',group:'preview',source:'internal',description:descriptor.description,inputSchema:descriptor.inputSchema}
})
const external:ToolSearchCandidate[]=['browser_snapshot','browser_click','browser_run_code_unsafe'].map(name=>({name,source:'external',server:'playwright',description:'Browser automation',inputSchema:{}}))
describe('Browser discovery in competing catalogues',()=>{
  for(const [label,tools] of [['native',internal],['mixed',[...external,...internal]]] as const){
    it(label,()=>{
      const queries=['browser','browser click','browser snapshot','navegador','browser video','browser screenshot','browser open','prévia','browser inspect','browser filter']
      const first=queries.map(query=>rankToolCandidates(tools,{query}).items[0]?.name ?? 'none')
      expect(first.filter(name=>name.startsWith('oxespace_'))).toHaveLength(queries.length)
    })
  }
  it.each([
    ['abra meu sistema em localhost:5173', 'oxespace_open_web_preview'],
    ['open https://example.org/app', 'oxespace_open_web_preview'],
    ['acesse o site', 'oxespace_open_web_preview'],
    ['preencha o formulário na página', 'oxespace_preview_interact'],
    ['click the button on the web page', 'oxespace_preview_interact'],
    ['tirar print da página', 'oxespace_capture_web_preview'],
    ['captura de tela do site', 'oxespace_capture_web_preview'],
    ['browser snapshot', 'oxespace_preview_interact']
  ])('recognizes the requested action in "%s"', (query, name) => {
    expect(rankToolCandidates([...external, ...internal], {query}).items[0]?.name).toBe(name)
  })
  it.each(['codex','claude','antigravity'] as const)('recomputes the start catalogue for %s in both surfaces', provider => {
    const modes = projectToolModes(undefined)
    for (const code of [true, false]) {
      const plan = () => sessionToolPlan(usesToolSearch(provider, {}), { code }, modes, { provider })
      modes.preview.mode = 'always'
      expect(plan().tools).toEqual(expect.arrayContaining(internal.map(t => t.name)))
      modes.preview.mode = 'off'
      for (const tool of internal) expect(plan().tools).not.toContain(tool.name)
      expect(plan().enableable.preview).toBeUndefined()
    }
  })
  it('keeps explicit selection and respects the filtered catalogue',()=>{
    expect(rankToolCandidates([...internal,...external],{query:'browser_click'}).items[0]?.name).toBe('browser_click')
    expect(rankToolCandidates([...internal,...external],{query:'browser',category:'playwright'}).items.every(item=>item.source==='external')).toBe(true)
    expect(rankToolCandidates(external,{query:'browser'}).items.every(item=>item.source==='external')).toBe(true)
  })
})
