import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export function assess(snapshot) {
  const issues = []
  if (snapshot.writers.length !== 1 || snapshot.writers[0] !== 'propagno') issues.push('Only propagno can have write access')
  if (!snapshot.main.strict || !snapshot.main.contexts.includes('CI result') || !snapshot.main.admins ||
      snapshot.main.force || snapshot.main.deletion || !snapshot.main.pr) issues.push('Enforce PR + up-to-date CI result on main including admins')
  if (!snapshot.tags) issues.push('Protect refs/tags/v* against updates and deletions without bypass')
  for (const name of ['windows-signing', 'android-release', 'release']) {
    const env = snapshot.environments.find(v => v.name === name)
    if (!env || env.reviewers.length !== 1 || env.reviewers[0] !== 'propagno' || env.bypass !== false ||
        env.refs.length !== 1 || env.refs[0] !== 'tag:v*' || env.preventSelfReview !== false) issues.push('Require sole-owner approval on tags v* for ' + name)
  }
  if (!snapshot.pins) issues.push('Require full SHA pins for Actions')
  return issues
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const get = path => JSON.parse(execFileSync('gh', ['api','--method','GET','repos/propagno/oxespace/' + path], {encoding:'utf8'}))
  const main = get('branches/main/protection')
  const environments = get('environments?per_page=100').environments
    .filter(e => ['release','android-release','windows-signing'].includes(e.name)).map(e => {
      const rule = e.protection_rules.find(r => r.type === 'required_reviewers')
      return { name:e.name, bypass:e.can_admins_bypass, preventSelfReview:rule?.prevent_self_review,
        reviewers:rule?.reviewers.map(r => r.reviewer.login || 'team') ?? [],
        refs:e.deployment_branch_policy?.custom_branch_policies ?
          get('environments/' + e.name + '/deployment-branch-policies').branch_policies.map(p => p.type + ':' + p.name) : [] }
    })
  const rules = get('rulesets?per_page=100').filter(r => r.target === 'tag' && r.enforcement === 'active').map(r => get('rulesets/' + r.id))
  const snapshot = {
    writers:JSON.parse(execFileSync('gh', ['api','--method','GET','--paginate','--slurp',
      'repos/propagno/oxespace/collaborators?per_page=100'], {encoding:'utf8'})).flat().filter(c => c.permissions.push).map(c => c.login),
    main:{ strict:main.required_status_checks?.strict, contexts:main.required_status_checks?.contexts ?? [],
      admins:main.enforce_admins.enabled, force:main.allow_force_pushes.enabled, deletion:main.allow_deletions.enabled,
      pr:Boolean(main.required_pull_request_reviews) },
    environments, pins:get('actions/permissions').sha_pinning_required,
    tags:rules.some(r => r.bypass_actors?.length === 0 && r.conditions.ref_name.include.includes('refs/tags/v*') &&
      !r.conditions.ref_name.exclude.length && ['update','deletion'].every(type => r.rules.some(rule => rule.type === type)))
  }
  const issues = assess(snapshot)
  console.log(JSON.stringify({ snapshot, issues },null,2))
  if (issues.length) process.exitCode = 1
}
