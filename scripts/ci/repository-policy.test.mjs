import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assess } from './repository-policy.mjs'

test('single operator, current integration result, immutable tags and approval boundaries', () => {
  const target = { writers:['propagno'], pins:true, tags:true, main:{strict:true,contexts:['CI result'],admins:true,pr:true},
    environments:['release','android-release','windows-signing'].map(name => ({ name, reviewers:['propagno'], refs:['tag:v*'], bypass:false, preventSelfReview:false })) }
  assert.deepEqual(assess(target), [])
  for (const change of [{writers:['propagno','bot']},{pins:false},{tags:false},{main:{...target.main,strict:false}},
    {environments:target.environments.map(e => ({...e,bypass:undefined}))},
    {environments:target.environments.map(e => ({...e,preventSelfReview:true}))},
    {environments:target.environments.map(e => ({...e,refs:['branch:main']}))},{environments:[]}])
    assert.ok(assess({...target,...change}).length)
})
