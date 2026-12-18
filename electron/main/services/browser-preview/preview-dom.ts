import type { PreviewRequest } from './preview-automation'

/** Fixed code in Chromium's isolated world. Only typed data crosses into it. Keep DOM
 * identity, not a selector that may resolve to a replacement after approval. */
export function operationScript(input: PreviewRequest, nonce: string): string {
  const { action, ref, seconds, name, role, condition, option, deltaY, destinationRef } = input
  const params = JSON.stringify({ action, ref, seconds, name, role, condition, option, deltaY, destinationRef, nonce })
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
    function visible(el){
      const r=el.getBoundingClientRect()
      const win=el.ownerDocument.defaultView
      return r.width>0 && r.height>0 && r.top<win.innerHeight && r.left<win.innerWidth && r.bottom>0 && r.right>0 &&
        el.checkVisibility({opacityProperty:true,visibilityProperty:true})
    }
    const isDisabled=el=>el.matches(':disabled,[aria-disabled="true"],[inert]') || !!el.closest('[inert]')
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
          if(role!==p.role) continue
          const ids = el.getAttribute('aria-labelledby')?.trim().split(/\\s+/).slice(0,16) ?? []
          const ariaName = ids.map(id=>{
            const source=el.getRootNode().getElementById(id)
            return source && allowed(source) ? source.textContent?.trim() : ''
          }).filter(Boolean).join(' ')
          const label=(ariaName || el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.getAttribute('title') || el.getAttribute('alt') || el.innerText || '').trim()
          if(label===p.name && visible(el)) matches.push(el)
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
    const el=bound(p.ref)
    if(!el || !allowed(el)) return fail('stale_target')
    if(!visible(el) || isDisabled(el)) return fail('not_actionable')
    if(p.action==='selectOption'){
      if(el.localName!=='select' || el.multiple) return fail('unsupported')
      const options=Array.from(el.options).filter(o=>o.value===p.option && !isDisabled(o))
      if(options.length!==1) return fail('ambiguous_target')
      el.selectedIndex=options[0].index
      for(const type of ['input','change']) el.dispatchEvent(new Event(type,{bubbles:true}))
      return {selected:el.selectedOptions[0]===options[0]}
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
        const hit=node.getRootNode().elementFromPoint(x,y)
        return hit && node.contains(hit) ? {x,y} : null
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
