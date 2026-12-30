import { describe, expect, it } from 'vitest'
import { BrowserEvidence, checkAccount, networkEvidence } from '../../electron/main/services/browser-preview/preview-qa'
import { validatePreview } from '../../electron/main/services/browser-preview/preview-contract'

const page = 'https://fixture.test'
const url = page + '/private-identity?code=sensitive#secret'

describe('Browser authenticated QA', () => {
  it('accepts previous inspect calls and requires a complete, scoped account check', () => {
    const check = {expectedProfile:'reseller',accountLabel:'Revenda'}
    for (const args of [{},{offset:3},check,{...check,offset:10}])
      expect(() => validatePreview({action:'inspect',...args})).not.toThrow()
    for (const args of [{expectedProfile:'admin'}, {accountLabel:'a'}, {...check,accountLabel:' '},
      {...check,expectedProfile:'guest'}, {...check,accountLabel:'a'.repeat(81)}, {...check,action:'click'},
      {...check,headers:true}, {...check,action:'network'}, {action:'network',body:true}])
      expect(() => validatePreview({action:'inspect',...args})).toThrow()
    expect(checkAccount(undefined,'reseller',true).accountCheck).toBe('profile_mismatch')
    expect(checkAccount('admin','reseller',true).accountCheck).toBe('profile_mismatch')
    expect(checkAccount('reseller','reseller',false).accountCheck).toBe('not_confirmed')
    expect(checkAccount('reseller','reseller',true).accountCheck).toBe('label_visible')
  })

  it('keeps only same-origin outcomes and separates 401, 403 and transport failures', () => {
    const guest = {} as never
    const qa = new BrowserEvidence()
    const signal = new AbortController()
    const observed = qa.begin(guest,signal.signal)
    const request = (requestId:string, status:number, target = url) => {
      const request = {method:'POST',url:target,headers:{Authorization:'private'},postData:'private'}
      qa.observe(guest,'Network.requestWillBeSent',{requestId,request,timestamp:1},false)
      if (!status) {
        qa.observe(guest,'Network.loadingFailed',{requestId,errorText:'sensitive',timestamp:1.2},true)
        return
      }
      qa.observe(guest,'Network.responseReceived',{requestId,response:{status,headers:{cookie:'secret'}}},false)
      qa.observe(guest,'Network.loadingFinished',{requestId,timestamp:1.1},false)
    }
    request('1',401)
    request('2',403)
    request('3',0)
    request('4',500,'https://other.test/private')
    qa.captured(guest,400,300,3)
    const data = networkEvidence(page,[{name:url,duration:4,transferSize:12}],observed)
    expect(data.requests).toHaveLength(3)
    expect(data.requests[0]).toMatchObject({method:'POST',status:401,durationMs:100})
    expect(data.report).toMatchObject({httpErrors:2,unauthorizedObserved:true,forbiddenObserved:true,failed:1,consoleErrors:1,
      captures:[{width:400,height:300,redactions:3}]})
    expect(JSON.stringify(data)).not.toMatch(/sensitive|secret|private|other.test|Authorization|cookie/)
    signal.abort()
    request('5',200)
    expect(observed.log.rows()).toHaveLength(4)
    const fresh = qa.begin(guest,new AbortController().signal)
    expect(networkEvidence(page,[],fresh).requests).toHaveLength(0)
    expect(fresh.captures).toEqual([])
  })

  it('keeps HTTP status across a Chromium body cancellation and distinguishes an interrupted download', () => {
    const qa = new BrowserEvidence(), guest = {} as never
    const evidence = qa.begin(guest,new AbortController().signal)
    for (const status of [204,200]) {
      const requestId = String(status)
      qa.observe(guest,'Network.requestWillBeSent',{requestId,request:{method:'GET',url}},false)
      qa.observe(guest,'Network.responseReceived',{requestId,response:{status}},false)
      qa.observe(guest,'Network.loadingFailed',{requestId,canceled:true,errorText:'net::ERR_ABORTED'},false)
    }
    expect(networkEvidence(page,[],evidence).requests).toMatchObject([
      {status:204,outcome:'response'}, {status:200,outcome:'canceled'}
    ])
  })

  it('holds actions after an unsuccessful check until a matching account is visible', () => {
    const qa = new BrowserEvidence(), guest = {} as never
    const evidence = qa.begin(guest,new AbortController().signal)
    expect(()=>qa.assertAccount(guest)).not.toThrow()
    evidence.account = 'profile_mismatch'
    expect(()=>qa.assertAccount(guest)).toThrow('Preview account check required')
    evidence.account = 'not_confirmed'
    expect(()=>qa.assertAccount(guest)).toThrow('Preview account check required')
    evidence.account = 'label_visible'
    expect(()=>qa.assertAccount(guest)).not.toThrow()
  })

  it('bounds traffic and resets evidence between principals sharing the same page', () => {
    const qa = new BrowserEvidence(), guest = {} as never, signal = new AbortController().signal
    const evidence = qa.begin(guest,signal,{kind:'pane',id:'a'} as never)
    const rows = Array.from({length:500},(_,i) => {
      qa.observe(guest,'Network.requestWillBeSent',{requestId:String(i),request:{method:'SECRET',url}},false)
      return {name:url,duration:5,transferSize:100}
    })
    const data = networkEvidence(page,rows,evidence)
    expect(data.requests).toHaveLength(50)
    expect(data.resources).toHaveLength(50)
    expect(JSON.stringify(data)).not.toContain('SECRET')
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(24000)
    expect(qa.begin(guest,signal,{kind:'pane',id:'b'} as never).log.rows()).toHaveLength(0)
  })
})
