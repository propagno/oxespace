// Read at most four sparse batches without a round trip or replacing earlier element references.
export function inspectScript(token?: string, offset?:number) {
  return `(() => {
          const selector = el => {
            if(el.id) return '#' + CSS.escape(el.id)
            const path=[]; let node=el
            while(node && node !== document.documentElement) {
              const tag=node.localName; const peers=[...node.parentElement.children].filter(n=>n.localName===tag)
              path.unshift(tag + ':nth-of-type(' + (peers.indexOf(node)+1) + ')'); node=node.parentElement
            }
            return 'html > ' + path.join(' > ')
          }
          const seen = new Set()
          const vw = Math.max(1, innerWidth), vh = Math.max(1, innerHeight)
          const visibleOk = e => {
            if (seen.has(e) || e.closest('[data-private],[data-sensitive],input[type=password],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^=cc-]')) return false
            const r = e.getBoundingClientRect()
            if (!r.width || !r.height) return false
            if (e.closest('[data-private], [data-sensitive],input[type=password],[autocomplete=one-time-code]')) return false
            const st = getComputedStyle(e)
            if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false
            return true
          }
          const nonce = ${JSON.stringify(token ?? null)}
          const start = ${JSON.stringify(offset ?? 0)}
          const primary = [...document.querySelectorAll('summary,dialog,[role="dialog"],[role="grid"],[role="row"],[role="alert"],[role="status"],table,a,button,input,select,textarea,[role="button"],[role="textbox"],[role="option"],[role="menuitem"],[role="tab"],[role="gridcell"],[contenteditable="true"],[contenteditable=""],[tabindex]:not([tabindex="-1"]),[onclick],h1,h2,h3')]
          const cards = [...document.querySelectorAll('img,video,div,li,article,figure')]
          const media = nonce ? Array.from(document.querySelectorAll('video,audio')) : []
          const important = document.querySelectorAll('dialog,[role="dialog"],[role="alert"],[role="status"],h1')
          const candidates=[...new Set([...important,...media,...primary,...cards])]
          const priority=new Set([...primary,...media])
          const raw=[], indices=[]
          let cursor=start
          while(cursor<candidates.length && cursor<start+1600 && (cursor<start+400 || raw.length<12) && raw.length<(nonce?100:180)){
            const index=cursor++,e=candidates[index]
            if(!visibleOk(e)) continue
            if(!priority.has(e)){
              const r=e.getBoundingClientRect()
              if(r.width<24 || r.height<24 || r.width*r.height>vw*vh*0.7) continue
              const image=e.localName==='img' || e.localName==='video'
              if(getComputedStyle(e).cursor!=='pointer' && !(image && r.width>=48 && r.height>=48)) continue
              if(!image && e.querySelector('a,button,[role="button"]')) continue
              if(e.parentElement?.closest('button,a,[role=button]')) continue
            }
            seen.add(e)
            raw.push(e)
            indices.push(index)
          }
          if(nonce) globalThis.__oxeBound = {nonce,items:raw.map(el=>new WeakRef(el))}
          return {
            ...(cursor<candidates.length ? {truncated:true,nextOffset:cursor<=50000?cursor:undefined}:{}),
            title: document.title.slice(0, 200),
            ready: document.readyState,
            viewport: { width: innerWidth, height: innerHeight },
            elements: raw.map((e, index) => {
              const r = e.getBoundingClientRect()
              const label = (
                e.getAttribute('aria-label') ||
                e.labels?.[0]?.innerText ||
                e.getAttribute('title') ||
                e.getAttribute('alt') ||
                (['input','textarea','select'].includes(e.localName) ? e.getAttribute('placeholder') : (e.isContentEditable ? (e.getAttribute('aria-placeholder') || e.getAttribute('data-placeholder')) :
                   e.querySelector('[data-private],[data-sensitive],textarea,[contenteditable]') || e.matches('table,dialog,[role=grid]') ? '' : e.textContent)) ||
                ''
              ).trim().replace(/\\s+/g, ' ').slice(0, 120)
              const disabled = Boolean(e.disabled || e.getAttribute('aria-disabled') === 'true')
              const contentEditable = Boolean(e.isContentEditable)
              const iconOnly = !label && Boolean(e.localName === 'img' || e.localName === 'video' || e.querySelector('svg, img, video, i, [class*="icon"]'))
              return {
                ref: 'e' + (index + 1),
                selector: selector(e),
                tag: e.localName,
                index:indices[index],
                type: e.getAttribute('type'),
                role: e.getAttribute('role') || ({button:'button',textarea:'textbox',a:'link',select:'combobox',summary:'button',h1:'heading',h2:'heading',h3:'heading'}[e.localName] || (e.localName==='input'?({checkbox:'checkbox',radio:'radio',submit:'button',search:'searchbox'}[e.type]||'textbox'):null)),
                checked: ['checkbox','radio'].includes(e.type)?e.checked:undefined,
                expanded:e.getAttribute('aria-expanded')??undefined,
                label,
                disabled,
                contentEditable,
                iconOnly,
                rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
              }
            })
          }
        })()`
}
