import type { PreviewRequest } from './preview-automation'

// Shared by the original click path and the extended form actions. A familiar label
// alone never opts a form, destructive ancestor or explicit confirmation into automation.
export const routineContext = `control => {
  if (control.form) return false
  const danger = /delete|remove|destroy|erase|purchase|payment|transfer|logout|send|buy|pay|submit|confirm|excluir|apagar|remover|comprar|pagar|transferir|sair|enviar|salvar/i
  for (let node = control; node; node = node.parentElement || node.getRootNode().host) {
    if (node.matches('form,[role=form],[onclick],[data-danger],[data-destructive],[data-confirm],[data-private],[data-sensitive],[inert],[aria-disabled=true]')) return false
    if (danger.test([node.dataset?.action, node.getAttribute('aria-description')].join(' '))) return false
  }
  return !danger.test([control.name, control.id, control.title, control.textContent, control.href, control.getAttribute('aria-label')].join(' '))
}`

/** Fixed code in Chromium's isolated world. Only typed data crosses into it. Keep DOM
 * identity, not a selector that may resolve to a replacement after approval. */
export function operationScript(input: PreviewRequest, nonce: string, probe = false, expected?: Record<string, unknown>): string {
  const { action, ref, seconds, name, role, condition, option, deltaY, destinationRef } = input
  const params = JSON.stringify({ action, ref, seconds, name, role, condition, option, deltaY, destinationRef, nonce, by: input.by, probe, expected, text: probe ? undefined : input.text })
  return (
    `(async () => {
    const p = ` +
    params +
    `
    const set = globalThis.__oxeBound
    const fail = reason => ({reason})
    const sensitive = 'input[type="password"],input[autocomplete*="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"],[data-private],[data-sensitive]'
    function allowed(el) {
      for(let n=el;n;n=n.parentElement || n.getRootNode().host || n.ownerDocument.defaultView?.frameElement){
        if(n.matches(sensitive) || !n.isConnected) return false
      }
      return true
    }
    function visible(el, requireViewport=true){
      const r=el.getBoundingClientRect()
      const win=el.ownerDocument.defaultView
      return r.width>0 && r.height>0 && (!requireViewport || (r.top<win.innerHeight && r.left<win.innerWidth && r.bottom>0 && r.right>0)) &&
        el.checkVisibility({opacityProperty:true,visibilityProperty:true})
    }
    function isDisabled(el) {
      if(el.matches(':disabled')) return true
      for(let n=el;n;n=n.getRootNode().host || n.ownerDocument.defaultView?.frameElement){
        if(n.closest('[inert],[aria-disabled="true"]')) return true
      }
      return false
    }
    // A hit inside a shadow root is insufficient if an outer layer covers its host.
    function uncovered(el,x,y) {
      for(let n=el;n;){
        const root=n.getRootNode()
        const hit=root.elementFromPoint(x,y)
        if(!hit || !n.contains(hit)) return false
        n=root.host
      }
      return true
    }
    const bound = id => set?.nonce===p.nonce && set.items[Number(id.slice(1))-1]?.deref()
    if(!set || set.nonce!==p.nonce) return fail('stale_target')
    if(p.action==='locate' || p.action==='waitFor'){
      const matches=[]
      let remaining=4000
      const roles={BUTTON:'button',SELECT:'combobox',TEXTAREA:'textbox',A:'link',VIDEO:'video',AUDIO:'audio',OPTION:'option',IMG:'img'}
      const scan=(root,depth)=>{
        if(depth>6){remaining=-1;return}
        const walker=root.ownerDocument?.createTreeWalker(root,1) || root.createTreeWalker(root,1)
        while(walker.nextNode()){
          const el=walker.currentNode
          if(--remaining<0) return
          if(!allowed(el)) continue
          if(el.shadowRoot) scan(el.shadowRoot,depth+1)
          if(el.localName==='iframe' && el.contentDocument && el.contentWindow.location.origin===location.origin) scan(el.contentDocument,depth+1)
          const role=el.getAttribute('role') || roles[el.tagName] || (el.tagName==='INPUT' ? ({checkbox:'checkbox',radio:'radio',submit:'button'}[el.type] || 'textbox') : '')
          if((!p.by || p.by==='role') && role!==p.role) continue
          const ids = el.getAttribute('aria-labelledby')?.trim().split(/\\s+/).slice(0,16) ?? []
          const ariaName = ids.map(id=>{
            const source=el.getRootNode().getElementById(id)
            return source && allowed(source) ? source.textContent?.trim() : ''
          }).filter(Boolean).join(' ')
          const label=(ariaName || el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.getAttribute('title') || el.getAttribute('alt') || el.innerText || '').trim()
          if(p.by==='label' && !(el.labels?.length || el.hasAttribute('aria-label') || ids.length)) continue
          const text=p.by==='text' ? el.innerText?.trim() : label
          // Match the role worker across the document, including duplicates below the fold.
          // Dispatch still requires a visible, unobscured target inside the viewport.
          if(text===p.name && visible(el,false)) matches.push(el)
        }
      }
      scan(document,0)
      if(remaining<0) return fail('scan_limit')
      if(matches.length>1) return fail('ambiguous_target')
      const el=matches[0]
      if(p.condition==='hidden') return {matched:!el}
      if(!el || (p.condition==='enabled' && isDisabled(el))) return {matched:false}
      let index=set.items.findIndex(item=>item.deref()===el)
      if(index<0){
        if(set.items.length>=200) return fail('scan_limit')
        index=set.items.push(new WeakRef(el))-1
      }
      return {matched:true,ref:'e'+(index+1),disabled:isDisabled(el)}
    }
    if(p.action==='diagnostics'){
      const controls=Array.from(document.querySelectorAll('input,textarea,select,button')).slice(0,500)
      return {viewport:{width:innerWidth,height:innerHeight},overflow:document.documentElement.scrollWidth>innerWidth,
        missingLang:!document.documentElement.lang,imagesWithoutAlt:document.querySelectorAll('img:not([alt])').length,
        unlabeled:controls.filter(n=>allowed(n)&&visible(n)&&!n.labels?.length&&!n.innerText?.trim()&&
          !n.getAttribute('aria-label')&&!n.getAttribute('aria-labelledby')&&!n.title).length}
    }
    const el=bound(p.ref)
    if(!el || !allowed(el)) return fail('stale_target')
    if(!visible(el) || isDisabled(el)) return fail('not_actionable')
    if(['focus','doubleClick','check','uncheck','typeText','selectOption'].includes(p.action)){
      if(el.ownerDocument!==document || el.matches('input[type=file]')) return fail('unsupported')
      const controlLabel=()=>(el.getAttribute('aria-label')||el.labels?.[0]?.innerText||el.innerText||el.title||'').trim().slice(0,100)
      const label=controlLabel()
      const hint=[label,el.name,el.id,el.autocomplete,el.placeholder,el.dataset.action,el.title,el.getAttribute('aria-description')].join(' ')
      if(/secret|token|password|senha|passcode|otp|credit|card.number|api.key|pin.code/i.test(hint)) return fail('unsupported')
      if(p.action==='typeText' && (el.readOnly || !el.matches('textarea,input:is(:not([type]),[type=text],[type=search])'))) return fail('unsupported')
      if(['check','uncheck'].includes(p.action) && !el.matches('input[type=checkbox]')) return fail('unsupported')
      let option
      if(p.action==='selectOption'){
        if(el.localName!=='select' || el.multiple) return fail('unsupported')
        for(const candidate of el.options){
          if(candidate.value!==p.option || isDisabled(candidate)) continue
          if(option) return fail('ambiguous_target')
          option=candidate
        }
        if(!option) return fail('not_actionable')
      }
      const r=el.getBoundingClientRect()
      const x=r.left+r.width/2,y=r.top+r.height/2
      if(!uncovered(el,x,y)) return fail('not_actionable')
      const routine=(${routineContext})(el) && !el.closest('a') &&
        !/delete|remove|send|buy|pay|submit|confirm|excluir|apagar|pagar|enviar|comprar|salvar/i.test(hint) &&
        p.action!=='doubleClick' && (el.type==='search'||/^(buscar|pesquisar|filtrar|ativos|search|filter|active)$/i.test(label))
      const bounds=box=>[box.x,box.y,box.width,box.height].map(Math.round).join(',')
      const rect=bounds(r)
      if(p.probe) return {routine,label,rect}
      if(p.expected?.label!==label || p.expected.routine!==routine || p.expected.rect!==rect) return fail('stale_target')
      const actionKey=()=>JSON.stringify([controlLabel(),el.dataset.action,el.type,el.name,el.autocomplete,
        el.placeholder,el.title,el.getAttribute('aria-description'),el.href,el.formAction,el.form?.action])
      const key=actionKey()
      const unchanged=()=>allowed(el) && !isDisabled(el) && visible(el) && actionKey()===key &&
        bounds(el.getBoundingClientRect())===rect && uncovered(el,x,y)
      if(p.action==='focus') { el.focus(); return unchanged()?{focused:el.matches(':focus')}:fail('unknown_outcome') }
      if(p.action==='doubleClick'){
        el.click()
        if(!unchanged()) return fail('unknown_outcome')
        el.click()
        if(!unchanged()) return fail('unknown_outcome')
        el.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))
        return {delivered:true}
      }
      if(p.action==='check'||p.action==='uncheck'){
        const desired=p.action==='check'
        if(el.checked!==desired) el.click()
        if(!unchanged()) return fail('unknown_outcome')
        return {changed:el.checked===desired,checked:el.checked}
      }
      if(p.action==='typeText'){
        let expected=el.value
        el.focus()
        const ready=()=>unchanged() && el.matches(':focus') && !el.readOnly && el.value===expected
        if(!ready()) return fail('unknown_outcome')
        el.setSelectionRange(expected.length,expected.length)
        for(const char of p.text){
          if(el.selectionStart!==expected.length || el.selectionEnd!==expected.length ||
            !document.execCommand('insertText',false,char)) return fail('unknown_outcome')
          expected+=char
          await Promise.resolve()
          if(!ready()) return fail('unknown_outcome')
        }
        return {typed:true}
      }
      if(option){
        if(el.selectedOptions[0]===option) return {selected:true}
        el.selectedIndex=option.index
        for(const type of ['input','change']){
          el.dispatchEvent(new Event(type,{bubbles:true}))
          await Promise.resolve()
          if(!unchanged() || el.multiple || el.selectedOptions[0]!==option ||
             option.value!==p.option || isDisabled(option)) return fail('unknown_outcome')
        }
        return {selected:true}
      }
    }
    if(p.action==='scrollElement'){
      const before=el.scrollTop
      el.scrollBy({top:p.deltaY,behavior:'instant'})
      return {moved:el.scrollTop!==before,scrollTop:el.scrollTop}
    }
    if(p.action==='drag'){
      const dest=bound(p.destinationRef)
      const point=node=>{
        if(!node || !allowed(node) || node.ownerDocument!==document || !visible(node) || isDisabled(node)) return null
        const r=node.getBoundingClientRect(), x=Math.floor(r.x+r.width/2), y=Math.floor(r.y+r.height/2)
        return uncovered(node,x,y) ? {x,y} : null
      }
      const from=point(el),to=point(dest)
      if(!from||!to || dest===el) return fail('not_actionable')
      return {from,to}
    }
    if(!['video','audio'].includes(el.localName)) return fail('unsupported')
    const state=()=>({currentTime:el.currentTime,duration:Number.isFinite(el.duration)?el.duration:null,
      paused:el.paused,ended:el.ended,readyState:el.readyState,errorCode:el.error?.code || null,
      seekable:Array.from({length:Math.min(10,el.seekable.length)},(_,i)=>[el.seekable.start(i),el.seekable.end(i)])})
    const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
    if(p.action==='mediaState') return state()
    if(el.error) return fail('media_error')
    if(p.action==='mediaPause'){
      el.pause()
      const at=el.currentTime
      await sleep(300)
      return {...state(),stable:el.paused && Math.abs(el.currentTime-at)<0.05}
    }
    if(p.action==='mediaPlay'){
      const at=el.currentTime
      try{ await Promise.race([el.play(),sleep(1500)]) }
      catch(e){ return fail(e.name==='NotAllowedError'?'gesture_required':'play_failed') }
      const until=performance.now()+3000
      while(!el.paused && el.currentTime-at<0.5 && performance.now()<until) await sleep(40)
      return {...state(),advanced:el.currentTime-at>=0.5}
    }
    if(p.action!=='mediaSeek' || !el.paused) return fail('pause_required')
    if(!state().seekable.some(([a,b])=>p.seconds>=a && p.seconds<=b)) return fail('outside_seekable')
    let presented=false,handle,paint
    const video=el.localName==='video'
    if(video && el.requestVideoFrameCallback) {
      const frame=(_,meta)=>{
        if(Math.abs(meta.mediaTime-p.seconds)>0.10) {
          handle=el.requestVideoFrameCallback(frame)
          return
        }
        // The decoder can report a frame while capturePage still sees the
        // previous composited surface. Let Chromium paint before confirming.
        paint=requestAnimationFrame(()=>{
          paint=requestAnimationFrame(()=>{presented=true})
        })
      }
      handle=el.requestVideoFrameCallback(frame)
    }
    try{
      el.currentTime=p.seconds
      const until=performance.now()+3500
      while((el.seeking || el.readyState<2 || (video && !presented)) && performance.now()<until) await sleep(25)
      return {...state(),framePresented:presented,positionVerified:!el.seeking && el.paused && el.readyState>=2 &&
        Math.abs(el.currentTime-p.seconds)<=0.10 && (!video || presented)}
    }finally{
      if(handle!==undefined) el.cancelVideoFrameCallback(handle)
      if(paint!==undefined) cancelAnimationFrame(paint)
    }
  })().catch(()=>({reason:'unknown_outcome'}))`
  )
}
