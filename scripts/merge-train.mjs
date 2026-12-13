// The merge train (S0.2): PRs labelled `na-fila` merge one at a time, each only after a green CI
// run on its current head, with that head up to date with main. Run by .github/workflows/merge-train.yml.
//
// Every run drives the OLDEST labelled PR one step (see `step`): unlabel it with the cause, update its
// branch with main, wait, or merge it. A merge moves on to the next PR in the same run.
//
// GITHUB_TOKEN caveat: what this token does (update a branch, merge) starts no usable run of other workflows
// (a branch update's pull_request runs would only wait for approval), so the train merges main into a branch
// with `[skip ci]`, dispatches the PR's CI on the updated branch and `ci.yml` on main after each merge itself,
// and cancels the PR's runs left on its superseded heads.
//
// The decision is a pure function (`step`), and the GitHub calls sit behind a small `api` object, so the
// unit tests (tests/unit/merge-train.test.ts) drive both with a fake API.

import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const LABEL = 'na-fila'
/**
 * The car that fixes a red main. While main is red and the hold is on (MERGE_TRAIN_HOLD_WHEN_MAIN_RED), the
 * train merges only cars with this label, added by a maintainer or an admin, and removes it after the merge.
 */
export const FIX_MAIN_LABEL = 'fix-main'
export const FIX_MAIN_ROLES = new Set(['admin', 'maintain'])
/**
 * While any open issue or PR carries this label (a release or a gate running, agents maturity M6), the train makes
 * no move at all: no merge, update, dispatch or batch. The cars keep their na-fila labels, so the queue goes on in
 * the same order once the label comes off; the 10-minute schedule picks that up.
 */
export const RELEASE_HOLD_LABEL = 'release-hold'
/** How many of main's latest completed CI runs are read: main is red when none of them passed. */
export const MAIN_HEALTH_RUNS = 3
/**
 * Checks every car must have passed, whatever branch protection says: ci.yml's summary job, which fails when
 * any job that had to run did not pass. Protection's required checks are added to these, never in place of
 * them, and any other check that failed on the head still keeps the car out (decisions.md, item 11).
 */
export const TRAIN_REQUIRED_CHECKS = ['CI result']
export const PREFIX = 'merge-train:'
export const STATE_MARKER = 'merge-train-state'
/** The workflow's own job name: its check run on a PR head is never a check the PR must pass. */
export const TRAIN_JOB_NAME = 'Merge train step'
export const CI_WORKFLOW = 'CI'
/** Workflows whose run on the head must be finished before the PR can merge (when they ran for it). */
export const WATCHED_WORKFLOWS = [CI_WORKFLOW, 'Android']
/**
 * Workflows the train dispatches on a branch it updated, because a GITHUB_TOKEN push starts none of them.
 * ci.yml always; the others only when they ran on the head before the update.
 */
export const DISPATCHABLE_WORKFLOWS = ['ci.yml', 'android.yml']
/**
 * Workflow names by file. GitHub's run `name` is the run-name when a workflow sets one (ci.yml titles its runs
 * "PR #N · …" and "Full check · <ref>"), so a run is identified by its workflow file, never by that name.
 */
export const WORKFLOW_NAME_BY_FILE = {
  'ci.yml': CI_WORKFLOW,
  'android.yml': 'Android',
  'nightly.yml': 'Nightly',
}
/** The workflow name for a run's `path` (".github/workflows/ci.yml"), or `fallback` for an unlisted file. */
export function workflowName(path, fallback) {
  const file = String(path ?? '').split('/').pop()
  return Object.hasOwn(WORKFLOW_NAME_BY_FILE, file) ? WORKFLOW_NAME_BY_FILE[file] : fallback
}

/**
 * Whether a run tested the commit it is reported on. A ci.yml dispatch builds `inputs.branch` when that is set,
 * and then titles itself "Full check · <that branch>" (or "Publish …", "Packaged smoke …"), so only a dispatch
 * titled exactly "Full check · <its own branch>" counts; its jobs are dropped with it. Runs of other events,
 * and the other workflows (which have no branch input), always test their own head.
 */
export function testsItsOwnHead(run) {
  if (run?.event !== 'workflow_dispatch' || String(run.path ?? '').split('/').pop() !== 'ci.yml') return true
  return (run.display_title ?? run.name) === `Full check · ${run.head_branch}`
}
export const DEFAULT_TIMEOUT_MINUTES = 60
/** How long a head may sit with no CI run at all before the train dispatches one itself. */
export const DISPATCH_GRACE_MS = 3 * 60_000
const IGNORED_CONCLUSIONS = new Set(['skipped', 'neutral'])

/**
 * OXE-141: the E2E shards are where flaky failures live (22% of CI runs failed on 14/11, nearly all E2E). A car or a
 * batch whose only failures are E2E shards (plus "CI result", which fails with them) gets its failed jobs run once
 * more before it leaves the queue or the batch breaks; a second failure takes it out as before. Unit, lint and the
 * other jobs are never repeated: a failure there is an answer.
 */
export const RETRYABLE_CHECK = /^E2E and native tests \(/
/**
 * The OxeQuery live matrices start PostgreSQL, MongoDB and an SSH server in containers on the runner. A container that
 * does not come up fails the job with no answer about the code (#859, 15/11: ECONNREFUSED 127.0.0.1:27017 and
 * "No public port '22' published"), so those jobs are repeatable once too, like the E2E shards (OXE-288).
 */
export const CONTAINER_CHECK = /^OxeQuery live tests \(/
/**
 * A job the runner cancelled or timed out is infrastructure, not an answer (car #816, 14/11: a linux unit shard sat
 * 45 minutes in apt-get until the job timed out, and the unit merge job then failed on that shard's result). Such a
 * failure is repeatable too, and so is the unit merge job that failed only because of it.
 */
const INFRA_CONCLUSIONS = new Set(['cancelled', 'timed_out'])
const UNIT_MERGE_CHECK = /^Unit and integration tests \((linux|windows)-x64\)$/
export function retryableFailure(failed) {
  const list = failed ?? []
  const name = (check) => String(check?.name ?? '')
  const infra = (check) => INFRA_CONCLUSIONS.has(check?.conclusion)
  const e2e = (check) => RETRYABLE_CHECK.test(name(check)) || CONTAINER_CHECK.test(name(check))
  const anyInfra = list.some(infra)
  return list.some((check) => e2e(check) || infra(check)) &&
    list.every((check) => e2e(check) || infra(check) || name(check) === 'CI result' || (anyInfra && UNIT_MERGE_CHECK.test(name(check))))
}
/** Run conclusions of runs that tested nothing: waiting for an approval that never came, or every job skipped. */
const UNTESTED_RUN_CONCLUSIONS = new Set(['action_required', 'skipped'])
/** Run states that still hold (or wait for) a runner. */
const ACTIVE_RUN_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested'])
export const SKIP_CI_NOTE = '[skip ci] The merge train dispatches CI on this head itself.'

/** A path glob (`**`, `*`, `?`) as a RegExp over a repository-relative path. */
export function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/'
      out += slash ? '(?:.*/)?' : '.*'
      i += slash ? 2 : 1
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += /[.+^${}()|[\]\\]/.test(c) ? `\\${c}` : c
  }
  return new RegExp(`^${out}$`)
}
const matchesAny = (path, globs) => globs.some((glob) => globToRegExp(glob).test(path))

/** Code roots: a Markdown file under one of them is never "docs" for the docs-only rule. */
export const CODE_ROOTS = ['src/', 'electron/', 'shared/', 'tests/', 'e2e/']
/**
 * Documentation a test or a CI gate reads, so a change to it is a code change for the docs-only rule. The one
 * list; tests/unit/merge-train.test.ts greps tests/ and e2e/ for doc paths and fails when a read is missing.
 * - README.md, SECURITY.md and every Markdown file under docs/: tests/unit/docs-links.test.ts checks their
 *   links (it skips docs/plans and docs/audits, see TEST_READ_DOCS_EXCEPT);
 * - docs/security/threat-model-owasp-agentic-1.4.md: tests/threat-model-refs.test.ts;
 * - docs/validation/mcp-coverage-1.4.md: tests/mcp-coverage.test.ts;
 * - THIRD_PARTY_NOTICES.md: ci.yml's "Check third-party notices" step (npm run notices:check).
 */
export const TEST_READ_DOCS = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'mobile/android/RELEASING.md', 'README.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'docs/**/*.md']
export const TEST_READ_DOCS_EXCEPT = ['docs/plans/**', 'docs/audits/**']
export const isTestReadDoc = (path) => matchesAny(path, TEST_READ_DOCS) && !matchesAny(path, TEST_READ_DOCS_EXCEPT)

/** A path whose change cannot change what CI tests: docs/**, .claude/** or *.md, outside code, and read by no test. */
export function isDocsOnlyPath(path) {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.split('/').includes('..')) return false
  if (CODE_ROOTS.some((root) => path.startsWith(root))) return false
  if (isTestReadDoc(path)) return false
  return path.startsWith('docs/') || path.startsWith('.claude/') || path.endsWith('.md')
}

/**
 * Whether every commit main gained since a car's merge base only adds or edits docs-only paths. Fails closed:
 * no commit list, a truncated list, a removal or a rename (a removed file may be a link target the docs-links
 * test checks; a rename's old path counts too), or any other path means "no".
 * commits: [{ files: [{ filename, previous_filename, status }], truncated }]
 */
export function docsOnlyCommits(commits) {
  if (!Array.isArray(commits) || commits.length === 0) return false
  return commits.every(
    (commit) =>
      commit &&
      commit.truncated !== true &&
      Array.isArray(commit.files) &&
      commit.files.every(
        (file) =>
          (file.status === 'added' || file.status === 'modified' || file.status === 'changed') &&
          isDocsOnlyPath(file.filename) &&
          (file.previous_filename == null || isDocsOnlyPath(file.previous_filename)),
      ),
  )
}

/**
 * The runs to cancel after the train moved a PR's branch from `replacedHead` to `headSha`: only runs on exactly
 * the head the train replaced (a push that landed after it is someone's new head, not a superseded one), of the
 * train's dispatchable workflows, from this repository, on this PR's branch (never the base), still queued or
 * running, not tied to another PR, and started by the PR itself (`pull_request`) or by the train (a
 * `workflow_dispatch` whose triggering actor is the train's bot). Never a person's manual dispatch, a push or a
 * tag run. Returns their ids.
 */
export function selectStaleRuns(runs, { number, headRef, headSha, replacedHead, repo, base = 'main' }) {
  if (!repo || !headRef || !isSha(headSha) || !isSha(replacedHead) || replacedHead === headSha || headRef === base) return []
  return (runs ?? [])
    .filter(
      (run) =>
        ACTIVE_RUN_STATUSES.has(run.status) &&
        run.headRepo === repo &&
        run.headBranch === headRef &&
        run.headBranch !== base &&
        run.headSha === replacedHead &&
        (run.event === 'pull_request' || (run.event === 'workflow_dispatch' && run.triggeringActor === TRAIN_LOGIN)) &&
        DISPATCHABLE_WORKFLOWS.includes(String(run.path ?? '').split('/').pop()) &&
        (run.pullRequests ?? []).every((n) => n === number),
    )
    .map((run) => run.id)
}
/** The login GitHub gives comments made with a workflow's GITHUB_TOKEN, and the GitHub Actions app id. */
export const TRAIN_LOGIN = 'github-actions[bot]'
export const ACTIONS_APP_ID = 15368
export const ACTIONS_APP_SLUG = 'github-actions'
/** Events whose runs on the head count; a pull_request_target or workflow_run run tests nothing of the PR. */
export const COUNTED_EVENTS = new Set(['push', 'pull_request', 'workflow_dispatch'])

/**
 * OXE-404 (CI LEVE NO PR): ci.yml runs only shard 2's build and brand conformance on a pull_request event, so the
 * PR's own run of it is evidence for the PR, not for a merge. A car merges only on a push or a workflow_dispatch run
 * of ci.yml (the full shape). Other watched workflows (Android) keep counting their pull_request runs.
 */
export function lightPullRequestRun(run) {
  return run?.name === CI_WORKFLOW && run?.event === 'pull_request'
}
/** Collaborator roles that may put a PR in the queue. */
export const LABELER_ROLES = new Set(['admin', 'maintain', 'write'])
/** The role lookup failed transiently: neither allowed nor refused. */
const ROLE_UNREAD = Symbol('role unread')

/**
 * Whether a failed read of the labeler's role says nothing about the role (OXE-404): GitHub's own error (5xx), a rate
 * limit (429, or a 403 that names one) or the network. The car then waits for the next step instead of leaving the
 * queue. Any other refusal (403, 404) still fails closed.
 */
export function transientLookupError(error) {
  const status = Number(error?.status)
  const text = `${error?.message ?? ''} ${error?.cause?.code ?? ''}`
  if (status === 429 || status >= 500) return true
  if (/rate limit/i.test(text)) return true
  if (Number.isFinite(status)) return false
  return error instanceof TypeError || /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network/i.test(text)
}
// Only a marker that ends the comment counts: text the train copies into the line above it (check names
// come from the PR's workflows) is cleaned, and can never be the last thing in the body anyway.
const STATE_RE = new RegExp(`\\r?\\n\\r?\\n<!-- ${STATE_MARKER} (\\{[^\\r\\n]*\\}) -->\\s*$`)
const SHA_RE = /^[0-9a-f]{40}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/

const short = (sha) => String(sha ?? '').slice(0, 7)
const time = (iso) => (iso ? Date.parse(iso) : 0)

// Line breaks, including the Unicode line and paragraph separators, and a zero-width space after '@'.
const LINE_BREAKS = new RegExp(`[${String.fromCharCode(0x0d, 0x0a, 0x2028, 0x2029)}]+`, 'g')
const MENTION_BREAK = '@' + String.fromCharCode(0x200b)
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCharCode(from + i)).join('')
// Zero-width and bidi control characters (U+200B-200F, U+202A-202E, U+2066-2069, U+FEFF), which can hide or reorder text.
const INVISIBLE = new RegExp(`[${range(0x200b, 0x200f)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}${String.fromCharCode(0xfeff)}]`, 'g')

/**
 * A name from GitHub (check, job, step, workflow) as it may appear in a comment: no HTML comment markers or
 * other angle brackets, no backticks, no line breaks, no live @mention, and short.
 */
export function cleanName(value) {
  const text = String(value ?? '')
    .replace(LINE_BREAKS, ' ')
    .replace(INVISIBLE, '')
    .replace(/[<>`]/g, '')
    .replace(/@/g, MENTION_BREAK)
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}

/** A link into this GitHub, or nothing. */
function cleanLink(url) {
  return typeof url === 'string' && /^https:\/\/github\.com\/[\w./%-]+$/.test(url) ? url : ''
}

const isSha = (value) => typeof value === 'string' && SHA_RE.test(value)
const isIso = (value) => typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value))

/**
 * The train's saved state (which head it waits on, since when, for which labelling) from its comment, or null
 * when the marker is missing or any field is out of shape. `since` may not be later than `now`.
 */
export function parseTrainState(body, now = Date.now()) {
  const match = STATE_RE.exec(body ?? '')
  if (!match) return null
  let value
  try {
    value = JSON.parse(match[1])
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (!(value.head === null || isSha(value.head))) return null
  if (!isIso(value.since) || Date.parse(value.since) > now) return null
  if (!(value.labeledAt === null || isIso(value.labeledAt))) return null
  const state = { head: value.head, since: value.since, labeledAt: value.labeledAt }
  if (value.dispatch !== undefined) {
    if (!Array.isArray(value.dispatch)) return null
    state.dispatch = allowedWorkflows(value.dispatch)
  }
  if (value.dispatchedFor !== undefined && value.dispatchedFor !== null) {
    if (!isSha(value.dispatchedFor)) return null
    state.dispatchedFor = value.dispatchedFor
  }
  return state
}

/** Only the fixed workflow files, each once. */
const allowedWorkflows = (files) => DISPATCHABLE_WORKFLOWS.filter((file) => files.includes(file))

/** The comment body the train keeps on a PR: one line for people, the state for the next run. */
export function renderComment(message, state) {
  const line = `${PREFIX} ${message}`
  return state ? `${line}\n\n<!-- ${STATE_MARKER} ${JSON.stringify(state)} -->` : line
}

/** Oldest labelling first (then lowest number); a PR listed twice counts once, at its latest labelling. */
export function orderQueue(entries) {
  const byNumber = new Map()
  for (const entry of entries) {
    const known = byNumber.get(entry.number)
    if (!known || time(entry.labeledAt) > time(known.labeledAt)) byNumber.set(entry.number, entry)
  }
  return [...byNumber.values()].sort((a, b) => {
    const at = (e) => (e.labeledAt ? time(e.labeledAt) : Number.POSITIVE_INFINITY)
    return at(a) - at(b) || a.number - b.number
  })
}

/** The most recent item per name (by `createdAt`/`startedAt`, else the later one in the list). */
function latestByName(items) {
  const byName = new Map()
  for (const item of items) {
    const known = byName.get(item.name)
    const stamp = (x) => time(x.createdAt ?? x.startedAt)
    if (!known || stamp(item) >= stamp(known)) byName.set(item.name, item)
  }
  return [...byName.values()]
}

/** Run conclusions that say nothing about main's health: the run stopped or never tested anything. */
const NO_VERDICT_CONCLUSIONS = new Set(['cancelled', 'skipped', 'neutral', 'action_required', 'stale'])

/**
 * Whether main is green: one of its latest MAIN_HEALTH_RUNS completed CI runs passed ("green" is a completed
 * run; cancelled or skipped ones say nothing). Fails closed: runs that could not be read, or none completed,
 * is red. `since` is the oldest red run after the last green one, for the hold message.
 * runs: [{ id, status, conclusion, headSha, htmlUrl, createdAt }], from `api.mainRuns` (main's own ci.yml runs)
 */
export function mainHealth(runs, n = MAIN_HEALTH_RUNS) {
  if (!Array.isArray(runs)) return { green: false, reason: "main's CI runs could not be read" }
  const done = runs
    .filter((r) => r?.status === 'completed' && r.conclusion && !NO_VERDICT_CONCLUSIONS.has(r.conclusion))
    .sort((a, b) => time(b.createdAt) - time(a.createdAt))
  if (done.slice(0, n).some((r) => r.conclusion === 'success')) return { green: true }
  if (!done.length) return { green: false, reason: 'main has no completed CI run' }
  const lastGreen = done.findIndex((r) => r.conclusion === 'success')
  const since = done[(lastGreen === -1 ? done.length : lastGreen) - 1]
  const url = cleanLink(since.htmlUrl)
  return { green: false, since, reason: `main red since ${short(since.headSha)}${url ? ` (${url})` : ''}` }
}

/**
 * One step of the train for the PR at the head of the queue.
 *
 * input: {
 *   pr: { number, draft, isFork, headSha, headRef, mergeable (true|false|null), mergeableState, changesRequested,
 *         labeledAt, labeledBy, labelerAllowed (the labeler has write, maintain or admin; null when a transient failure
 *         kept its role unread, OXE-404) } | null,
 *   behindBy,                          // commits of main the head lacks
 *   runs:   [{ name, path, headSha, status, conclusion, htmlUrl, createdAt }],   // workflow runs on the head
 *   checks: [{ name, headSha, status, conclusion, htmlUrl, failedStep, startedAt }], // check runs on the head
 *   trainRequiredChecks: string[],     // the train's own (TRAIN_REQUIRED_CHECKS); must have passed
 *   requiredChecks: string[],          // from branch protection; added to the train's own, never in their place
 *   trainState: { head, since, labeledAt } | null,
 *   now: ms, timeoutMinutes
 * }
 * output: { type: 'idle' | 'unlabel' | 'update' | 'dispatch' | 'wait' | 'merge', message, state, dispatch?, expectedHead? }
 */
export function step(input) {
  const { pr } = input
  if (!pr) return { type: 'idle', message: 'no pull request is labelled ' + LABEL }

  const now = input.now
  const timeoutMinutes = input.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES
  const labeledAt = pr.labeledAt ?? null
  // A state saved for an earlier labelling (the label was removed and added again) is ignored.
  const saved = input.trainState && input.trainState.labeledAt === labeledAt ? input.trainState : null
  const since = saved && saved.head === pr.headSha && saved.since ? saved.since : new Date(now).toISOString()
  const state = { head: pr.headSha, since, labeledAt }
  const savedDispatch = Array.isArray(saved?.dispatch) ? allowedWorkflows(saved.dispatch) : []
  if (savedDispatch.length) state.dispatch = savedDispatch
  if (saved?.dispatchedFor) state.dispatchedFor = saved.dispatchedFor
  const unlabel = (message) => ({ type: 'unlabel', message: `left the queue: ${message}`, state: null })
  const wait = (message) => {
    if (now - time(since) > timeoutMinutes * 60_000) {
      return unlabel(`waited more than ${timeoutMinutes} minutes for CI on ${short(pr.headSha)} (${message}). Label it again to retry.`)
    }
    return { type: 'wait', message: `waiting: ${message}.`, state }
  }

  if (pr.labelerAllowed === null && pr.labeledBy) {
    return wait(`the role of ${cleanName(pr.labeledBy)} could not be read (GitHub or the network failed); the next step asks again`)
  }
  if (pr.labelerAllowed !== true) {
    const who = pr.labeledBy ? cleanName(pr.labeledBy) : 'an unknown account'
    return unlabel(`the ${LABEL} label was added by ${who}, who has no write access to this repository.`)
  }
  // A head pushed after the label must have passed pr:ready too (prReadyCheck); the train's own updates are exempt.
  const ready = input.prReady
  if (ready?.required) {
    if (ready.ok === null) return wait(`the ${PR_READY_CONTEXT} status of ${short(ready.sha)} could not be read`)
    if (!ready.ok) return unlabel(`${short(ready.sha)} was pushed after the label and has no green ${PR_READY_CONTEXT}. Run \`npm run pr:ready\` on it and label it again.`)
  }
  if (pr.draft) return unlabel('the pull request is a draft. Mark it ready and label it again.')
  if (pr.isFork) return unlabel('the train only merges branches of this repository.')
  if (pr.mergeable === false || pr.mergeableState === 'dirty') {
    return unlabel('it conflicts with main. Merge main into it, resolve the conflicts and label it again.')
  }
  if (pr.changesRequested) return unlabel('a review requests changes.')
  if (pr.mergeable == null) return wait('GitHub is still computing whether it can merge')

  // Behind main only by docs-only commits (see docsOnlyCommits): the CI-tested combination is equivalent, so the
  // car is not updated again; the merge still pins the tested head, and main gets the tested tree plus docs.
  if (input.behindBy > 0 && input.docsOnlyBehind !== true) {
    const ran = new Set((input.runs ?? []).filter((r) => r.headSha === pr.headSha).map((r) => String(r.path ?? '').split('/').pop()))
    const dispatch = DISPATCHABLE_WORKFLOWS.filter((file) => file === 'ci.yml' || ran.has(file))
    return {
      type: 'update',
      message: `updating the branch with main (${input.behindBy} commit${input.behindBy === 1 ? '' : 's'} behind); CI then runs on the new head.`,
      // The head changes with the update, so the next run starts a fresh wait.
      state: { head: null, since: new Date(now).toISOString(), labeledAt, dispatch, dispatchedFor: null },
      dispatch,
      expectedHead: pr.headSha,
    }
  }

  const head = pr.headSha
  // A run that tested nothing (an unapproved bot run, or one with every job skipped) never stands for CI on the head.
  // OXE-404 (CI LEVE NO PR): a pull request's own CI run is the light shape (no E2E suite, no performance gate), so it
  // never stands for the CI a car merges on. Only a push or a dispatched run counts; with just the PR's run on the
  // head, CI has not started there, and the train dispatches the full check.
  const runs = latestByName(
    (input.runs ?? []).filter((r) => r.headSha === head && WATCHED_WORKFLOWS.includes(r.name) && !UNTESTED_RUN_CONCLUSIONS.has(r.conclusion) && !lightPullRequestRun(r)),
  )
  if (!runs.some((r) => r.name === CI_WORKFLOW)) {
    // Nothing started CI on this head (a GITHUB_TOKEN update starts no workflow, and the dispatch right after it
    // may have missed): after a short grace, so a push's own run can show up first, the train dispatches it once.
    const timedOut = wait(`${CI_WORKFLOW} has not started on ${short(head)}`)
    if (timedOut.type === 'wait' && saved?.dispatchedFor !== head && now - time(since) >= DISPATCH_GRACE_MS) {
      // After the train's own update, the workflows that had run on the PR; otherwise (an author's own [skip ci]
      // left the head with no runs) every dispatchable workflow, so no path-filtered gate is silently dropped.
      const dispatch = savedDispatch.length ? savedDispatch : [...DISPATCHABLE_WORKFLOWS]
      return {
        type: 'dispatch',
        message: `waiting: started ${CI_WORKFLOW} on ${short(head)}.`,
        state: { ...state, dispatch, dispatchedFor: head },
        dispatch,
      }
    }
    return timedOut
  }
  const running = runs.filter((r) => r.status !== 'completed')
  if (running.length) return wait(`${running.map((r) => cleanName(r.name)).join(', ')} still running on ${short(head)}`)

  const checks = latestByName((input.checks ?? []).filter((c) => c.headSha === head && c.name !== TRAIN_JOB_NAME))
  // The train's own required checks plus branch protection's: protection can add names, never narrow what is
  // checked, so turning required checks on in the repository settings changes nothing the train lets through.
  const required = [...new Set([...(input.trainRequiredChecks ?? []), ...(input.requiredChecks ?? [])])]
  // Every check that ran counts; a required one counts even when skipped (a skipped gate tested nothing).
  const considered = checks.filter((c) => !IGNORED_CONCLUSIONS.has(c.conclusion) || required.includes(c.name))
  const pending = considered.filter((c) => c.status !== 'completed')
  if (pending.length) return wait(`${pending.map((c) => cleanName(c.name)).join(', ')} still running on ${short(head)}`)

  const failures = considered.filter((c) => c.conclusion !== 'success' && (!IGNORED_CONCLUSIONS.has(c.conclusion) || required.includes(c.name)))
  const ciRun = runs.find((r) => r.name === CI_WORKFLOW)
  if (failures.length && retryableFailure(failures) && ciRun?.id && (ciRun.runAttempt ?? 1) < 2) {
    return {
      type: 'rerun',
      message: `waiting: re-running the failed E2E job(s) once on ${short(head)} (${failures.map((c) => cleanName(c.name)).join(', ')}); a second failure takes it out of the queue.`,
      // The wait starts again with the new attempt, so the re-run does not eat the car's timeout.
      state: { ...state, since: new Date(now).toISOString() },
      runId: ciRun.id,
    }
  }
  const failed = failures[0]
  if (failed) {
    const where = failed.failedStep ? ` at step "${cleanName(failed.failedStep)}"` : ''
    const url = cleanLink(failed.htmlUrl)
    const link = url ? ` (${url})` : ''
    return unlabel(`"${cleanName(failed.name)}" ${cleanName(failed.conclusion ?? 'failed')}${where} on ${short(head)}${link}. Fix it and label it again.`)
  }
  const failedRun = runs.find((r) => r.conclusion !== 'success' && !IGNORED_CONCLUSIONS.has(r.conclusion))
  if (failedRun) {
    const url = cleanLink(failedRun.htmlUrl)
    const link = url ? ` (${url})` : ''
    return unlabel(`${cleanName(failedRun.name)} ended ${cleanName(failedRun.conclusion ?? 'without a result')} on ${short(head)}${link}. Fix it and label it again.`)
  }
  // Every run is done and nothing failed, but a required check never ran on this head: never merge without it.
  const missing = required.filter((name) => !checks.some((c) => c.name === name))
  if (missing.length) return wait(`required check ${missing.map(cleanName).join(', ')} has not run on ${short(head)}`)

  const upToDate = input.behindBy > 0 ? 'green; main is ahead of it only by docs' : 'green and up to date with main'
  return { type: 'merge', message: `merged ${short(head)}, ${upToDate}.`, state: null, expectedHead: head }
}

// ---------------------------------------------------------------------------------------------------------------
// Batches (TECH LEAD go on #567). When the queue's first car changes only docs and tests, the train takes it and
// up to BATCH_MAX - 1 more such cars, merges their heads into train/batch-N (one merge commit each, made from main
// at that moment) and runs CI on that branch. No batch PR: the train's token cannot open one. Green, it posts
// "CI result" (description "batch train/batch-N", link to the batch run) on each member's exact tested head and
// merges the members in the batch's order, each only while main is still the commit the batch expects (its base,
// then the merge just made), so main ends with the tested tree. Anything else ends the batch: the branch is
// deleted and the members go on their own, labelled no-batch when the batch itself failed.
// Code batches (TECH LEAD, user OK on 09/11): when the first car changes code, the train takes up to CODE_BATCH_MAX
// cars that are each ready (a green pr:ready status and a green CI result on their own head) and independent (no
// file in common, at most one with a migration, none that changes a workflow, which only a person merges). A red
// code batch sends its members back on their own with no-batch, so each is tested alone: the one that breaks
// leaves the queue with its comment, the others merge.
// The batch's state is its branch: each commit is "merge-train batch N: #<pr> <head sha>" (with " code" at the
// end in a code batch) and has that head as its second parent; the first commit that is not one is the base.
// Nothing else is stored.
// ---------------------------------------------------------------------------------------------------------------

export const BATCH_PREFIX = 'train/batch-'
export const NO_BATCH_LABEL = 'no-batch'
export const BATCH_MAX = 5
/** At most this many cars in a code batch. */
export const CODE_BATCH_MAX = 3
/** Where migrations live: at most one member of a batch may add or change one (the order guard, #730). */
export const MIGRATIONS_DIR = 'electron/main/db/migrations/'
/** A batch whose CI has not started this long after it was built is given up. */
export const BATCH_START_MS = 15 * 60_000
/** GitHub lists at most 3000 files of a pull request; a longer list is never batched. */
export const BATCH_MAX_FILES = 3000
const BATCH_REF_RE = /^train\/batch-(\d+)$/
const BATCH_MESSAGE_RE = /^merge-train batch (\d+): #(\d+) ([0-9a-f]{40})( code)?$/
const FORBIDDEN_ROOTS = new Set(['.github', 'src', 'electron', 'shared', 'scripts'])

/**
 * A path a batch may carry (TECH LEAD's list): docs/**, Markdown anywhere outside .github and the app's code,
 * tests/**, and spec files under e2e/. Never .github/**, package*.json, scripts/**, a Playwright or Vitest
 * config, electron/, src/, shared/ or anything under an android/ folder.
 */
export function isBatchPath(path) {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\')) return false
  const parts = path.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false
  if (FORBIDDEN_ROOTS.has(parts[0]) || parts.includes('android')) return false
  const file = parts[parts.length - 1]
  if (/^package(-lock)?\.json$/.test(file) || /^(playwright|vitest)\b.*\.config\.[cm]?[jt]s$/.test(file)) return false
  if (parts[0] === 'docs' || parts[0] === 'tests') return true
  if (parts[0] === 'e2e') return /\.spec\.[cm]?[jt]sx?$/.test(file)
  return file.endsWith('.md')
}

/** The commit message of a member's merge into the batch branch; a code batch's ends with " code". */
export function batchMessage(number, pr, sha, code = false) {
  return `merge-train batch ${number}: #${pr} ${sha}${code ? ' code' : ''}`
}

/** A member from a batch commit's message, or null when the message is not one of this batch's. */
export function parseBatchMessage(message, number) {
  const match = BATCH_MESSAGE_RE.exec(String(message ?? '').split('\n')[0])
  if (!match || Number(match[1]) !== number) return null
  return { number: Number(match[2]), sha: match[3], code: Boolean(match[4]) }
}

/** The next batch number after every train/batch-N branch. */
export function nextBatchRef(names) {
  let max = 0
  for (const name of names) {
    const m = BATCH_REF_RE.exec(String(name))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}

/**
 * Why a PR may not join a batch, or null. pr is getPull's, plus files (the list) and the queue entry's flags.
 */
export function batchRefusal({ pr, entry, files, labelerAllowed, changesRequested, anyPath = false }) {
  if (!pr || pr.state !== 'open') return 'not open'
  if (labelerAllowed !== true) return 'labelled by someone without write access'
  if (entry.fixMain) return FIX_MAIN_LABEL
  if (entry.noBatch) return NO_BATCH_LABEL
  if (pr.draft) return 'draft'
  if (pr.isFork) return 'from a fork'
  if (String(pr.headRef ?? '').startsWith(BATCH_PREFIX)) return 'is a batch'
  if (pr.mergeable === false || pr.mergeableState === 'dirty') return 'conflicts with main'
  if (pr.mergeable == null) return 'mergeability unknown'
  if (changesRequested) return 'changes requested'
  if (!Array.isArray(files) || files.length === 0) return 'no file list'
  if (files.length >= BATCH_MAX_FILES || (pr.changedFiles != null && files.length !== pr.changedFiles)) return 'file list incomplete'
  if (anyPath) return null
  const other = files.find((path) => !isBatchPath(path))
  return other ? `changes ${cleanName(other)}` : null
}

export const isWorkflowPath = (path) => typeof path === 'string' && path.startsWith('.github/')
export const touchesMigration = (files) => files.some((path) => typeof path === 'string' && path.startsWith(MIGRATIONS_DIR))

/**
 * Why a PR may not join a code batch beside `members` ([{ number, files }]), or null. `ready`: whether its own head
 * has a green pr:ready status and a green CI result.
 */
export function codeBatchRefusal({ pr, entry, files, labelerAllowed, changesRequested, ready, members = [] }) {
  const base = batchRefusal({ pr, entry, files, labelerAllowed, changesRequested, anyPath: true })
  if (base) return base
  const workflow = files.find(isWorkflowPath)
  if (workflow) return `changes ${cleanName(workflow)} (a workflow PR is merged by a person)`
  if (ready?.prReady !== true) return 'no green pr:ready on its head'
  if (ready?.ciGreen !== true) return 'CI result is not green on its head'
  for (const member of members) {
    const shared = files.find((path) => member.files.includes(path))
    if (shared) return `shares ${cleanName(shared)} with #${member.number}`
  }
  if (touchesMigration(files)) {
    const other = members.find((member) => touchesMigration(member.files))
    if (other) return `adds a migration, and so does #${other.number}`
  }
  return null
}

/** Whether a head is ready for a code batch: its latest pr:ready status and its latest CI result both passed. */
export async function readiness(api, sha) {
  if (!api.commitStatuses || !api.listChecks) return { prReady: false, ciGreen: false }
  const [statuses, checks] = await Promise.all([api.commitStatuses(sha), api.listChecks(sha)])
  const prReady = (statuses ?? []).filter((x) => x.context === PR_READY_CONTEXT).sort((a, b) => time(b.createdAt) - time(a.createdAt))[0]
  const ci = latestByName((checks ?? []).filter((c) => c.name === 'CI result'))[0]
  return { prReady: prReady?.state === 'success', ciGreen: ci?.status === 'completed' && ci?.conclusion === 'success' }
}

/** A batch's state from its branch head, or null when the branch is not one of the train's batches. */
export async function readBatch(api, name, headSha) {
  const ref = BATCH_REF_RE.exec(name)
  if (!ref) return null
  const number = Number(ref[1])
  const members = []
  let sha = headSha
  let createdAt = null
  for (let i = 0; i <= BATCH_MAX; i++) {
    const commit = await api.getCommit(sha)
    createdAt ??= commit.date
    const parsed = parseBatchMessage(commit.message, number)
    if (!parsed) {
      if (members.length < 2 || new Set(members.map((m) => m.number)).size !== members.length) return null
      // One kind per batch: every member's message says code, or none does.
      if (new Set(members.map((m) => m.code)).size !== 1) return null
      return { branch: name, number, head: headSha, base: sha, createdAt, code: members[0].code, members: members.reverse() }
    }
    if (commit.parents.length !== 2 || commit.parents[1] !== parsed.sha) return null
    members.push(parsed)
    sha = commit.parents[0]
  }
  return null
}

/** Builds a batch from the queue's head when it qualifies; null leaves the run to the serial train. */
async function startBatch(api, queue, { log, actions }) {
  const members = []
  // The queue's first car decides the kind: docs and tests only, or code.
  let code = null
  for (const entry of queue) {
    if (members.length >= (code ? CODE_BATCH_MAX : BATCH_MAX)) break
    const pr = await api.getPull(entry.number)
    // When the first car cannot ride a batch, the train serves it on its own first.
    const files = pr && pr.state === 'open' ? await api.listFiles(entry.number) : null
    if (code === null) code = Array.isArray(files) && files.length > 0 && !files.every(isBatchPath)
    const refuse = async (labelerAllowed, changesRequested) => code
      ? codeBatchRefusal({ pr, entry, files, labelerAllowed, changesRequested, ready: labelerAllowed ? await readiness(api, pr.headSha) : { prReady: true, ciGreen: true }, members })
      : batchRefusal({ pr, entry, files, labelerAllowed, changesRequested })
    let reason = await refuse(true, false)
    if (!reason) {
      const [role, changesRequested] = await Promise.all([
        entry.labeledBy ? api.collaboratorRole(entry.labeledBy).catch(() => null) : null,
        api.changesRequested(entry.number),
      ])
      reason = await refuse(LABELER_ROLES.has(role), changesRequested)
    }
    if (reason) {
      if (!members.length) return false
      log(`batch: #${entry.number} stays out (${reason})`)
      continue
    }
    members.push({ number: entry.number, sha: pr.headSha, files })
  }
  if (members.length < 2) return false

  const number = nextBatchRef((await api.listBatchRefs()).map((r) => r.name))
  const branch = `${BATCH_PREFIX}${number}`
  const base = await api.mainSha()
  await api.createRef(branch, base)
  const merged = []
  for (const member of members) {
    try {
      const done = await api.mergeInto(branch, member.sha, batchMessage(number, member.number, member.sha, code))
      if (done) merged.push(member)
      else log(`batch: #${member.number} left out (its head is already on main)`)
    } catch (error) {
      if (error?.status !== 409) {
        await api.deleteRef(branch)
        throw error
      }
      log(`batch: #${member.number} left out (it conflicts with an earlier member)`)
    }
  }
  if (api.dryRun) {
    const plan = merged.map((m) => `post "CI result" on ${short(m.sha)} and merge #${m.number} pinned to it, only while main is the expected commit`).join('; then ')
    const message = `would build ${branch} from main ${short(base)} with ${merged.map((m) => `#${m.number}`).join(' ')}, dispatch ${CI_WORKFLOW} on it, and when green: ${plan}; then delete ${branch}.`
    actions.push({ type: 'batch', message })
    log(`batch: ${message}`)
    return true
  }
  const head = merged.length >= 2 ? await api.branchSha(branch) : null
  const read = head ? await readBatch(api, branch, head) : null
  if (!read || read.base !== base || read.members.length !== merged.length) {
    await api.deleteRef(branch)
    log(`batch: ${branch} not built (${merged.length} member(s) merged); serving the queue one by one`)
    return false
  }
  await api.dispatchWorkflow('ci.yml', branch)
  const list = merged.map((m) => `#${m.number}`).join(' ')
  const message = `built ${branch} from main ${short(base)} with ${list} (${code ? 'code: each ready, no file in common' : 'docs and tests only'}); started ${CI_WORKFLOW} on ${short(head)}.`
  actions.push({ type: 'batch', message })
  log(`batch: ${message}`)
  for (const m of merged) {
    await upsertComment(api, m.number, renderComment(`riding ${branch} with ${list}: CI runs on the batch, and this PR merges on head ${short(m.sha)} once it is green.`, null))
  }
  return true
}

/**
 * Merges one member pinned to its tested head; returns the merge commit's SHA. A 5xx is not an answer: GitHub may
 * have merged anyway, so the PR is read again first (merged: its merge commit), and otherwise the merge is tried
 * once more, only while main is still the expected commit and the head unchanged (batch-46 got a 500 on 04/11).
 */
export async function mergeMember(api, member, expected, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  try {
    return (await api.merge(member.number, member.sha))?.sha
  } catch (error) {
    if (!(error?.status >= 500)) throw error
    await sleep(5000)
    const pr = await api.getPull(member.number)
    if (pr?.merged && pr.mergeCommitSha) return pr.mergeCommitSha
    if (!pr || pr.state !== 'open' || pr.headSha !== member.sha || (await api.mainSha()) !== expected) throw error
    return (await api.merge(member.number, member.sha))?.sha
  }
}

/** One step of the batch on its branch: wait, give up, or merge the members. */
async function driveBatch(api, batch, queue, { now, timeoutMinutes, log, actions, sleep }) {
  const { branch, members } = batch
  const record = (type, message) => {
    actions.push({ type, message })
    log(`batch: ${message}`)
  }
  const sendBack = async (rest, why, noBatch) => {
    for (const m of rest) {
      const tail = noBatch ? ` It goes on its own now (labelled ${NO_BATCH_LABEL}; remove the label to let it batch again).` : ' It goes on its own or in a later batch.'
      await upsertComment(api, m.number, renderComment(`left ${branch}: ${why}.${tail}`, null))
      if (noBatch) await api.addLabel(m.number, NO_BATCH_LABEL)
    }
  }
  const giveUp = async (why, rest, noBatch) => {
    await sendBack(rest, why, noBatch)
    await api.deleteRef(branch)
    record('batch-end', `${branch} given up: ${why}`)
  }

  // Every member still queued, open and on the head the batch tested; otherwise the batch is rebuilt later.
  const queued = new Set(queue.map((e) => e.number))
  for (const m of members) {
    const pr = await api.getPull(m.number)
    if (!queued.has(m.number) || !pr || pr.state !== 'open' || pr.headSha !== m.sha) {
      return giveUp(`#${m.number} changed since the batch was built (left the queue, closed, or a new head)`, members.filter((x) => x.number !== m.number), false)
    }
  }

  const age = now - time(batch.createdAt)
  const runs = (await api.listRuns(batch.head)).filter((r) => r.name === CI_WORKFLOW && !UNTESTED_RUN_CONCLUSIONS.has(r.conclusion))
  const run = latestByName(runs)[0]
  if (!run) {
    if (age > BATCH_START_MS) return giveUp(`${CI_WORKFLOW} never started on ${short(batch.head)}`, members, true)
    return record('batch-wait', `${branch}: waiting for ${CI_WORKFLOW} to start on ${short(batch.head)}`)
  }
  const url = cleanLink(run.htmlUrl)
  const link = url ? ` (${url})` : ''
  if (run.status !== 'completed') {
    if (age > timeoutMinutes * 60_000) return giveUp(`${CI_WORKFLOW} ran more than ${timeoutMinutes} minutes${link}`, members, true)
    return record('batch-wait', `${branch}: ${CI_WORKFLOW} still running on ${short(batch.head)}${link}`)
  }
  const batchChecks = latestByName((await api.listChecks(batch.head)).filter((c) => c.headSha == null || c.headSha === batch.head))
  const result = batchChecks.find((c) => c.name === 'CI result')
  if (run.conclusion !== 'success' || result?.status !== 'completed' || result?.conclusion !== 'success') {
    // OXE-141: a batch broken only by E2E shards gets its failed jobs once more before it breaks into no-batch cars.
    const failures = batchChecks.filter((c) => c.status === 'completed' && c.conclusion !== 'success' && !IGNORED_CONCLUSIONS.has(c.conclusion))
    if (retryableFailure(failures) && run.id && (run.runAttempt ?? 1) < 2) {
      await api.rerunFailed(run.id)
      return record('batch-wait', `${branch}: re-running the failed E2E job(s) once on ${short(batch.head)} (${failures.map((c) => cleanName(c.name)).join(', ')})${link}`)
    }
    return giveUp(`the batch's ${CI_WORKFLOW} ended ${cleanName(run.conclusion ?? 'without a result')}${result ? `, CI result ${cleanName(result.conclusion ?? 'pending')}` : ', no CI result'}${link}`, members, true)
  }

  // Green: merge in the batch's order, each only on the main the batch expects. The branch is deleted however this
  // ends, an error thrown half-way included (#567 condition 4): the members left keep na-fila and are served again.
  let expected = batch.base
  const merged = []
  try {
    for (const [i, m] of members.entries()) {
      const rest = members.slice(i)
      const main = await api.mainSha()
      if (main !== expected) {
        await sendBack(rest, `main moved to ${short(main)} while ${short(expected)} was expected, so the tested tree no longer applies`, true)
        break
      }
      const pr = await api.getPull(m.number)
      if (!pr || pr.state !== 'open' || pr.headSha !== m.sha) {
        await sendBack(rest, `#${m.number} has a new head or was closed before its merge`, true)
        break
      }
      // The file rule again, at merge time: never a status on a head that changes anything outside docs and tests
      // (a docs batch) or that changes a workflow (a code batch).
      const files = await api.listFiles(m.number)
      const outside = !Array.isArray(files) || !files.length || files.length >= BATCH_MAX_FILES || (pr.changedFiles != null && files.length !== pr.changedFiles) ? 'its file list is incomplete' : files.find((path) => (batch.code ? isWorkflowPath(path) : !isBatchPath(path)))
      if (outside) {
        await sendBack(rest, `#${m.number} ${outside === 'its file list is incomplete' ? outside : `changes ${cleanName(outside)}`}, ${batch.code ? 'a workflow' : 'outside docs and tests'}`, true)
        break
      }
      await api.postStatus(m.sha, { state: 'success', context: 'CI result', description: `batch ${branch}`, targetUrl: url })
      let sha
      try {
        sha = await mergeMember(api, m, expected, sleep)
      } catch (error) {
        await sendBack(rest, `GitHub refused the merge of #${m.number} (${refusal(error)})`, true)
        break
      }
      merged.push(m)
      await upsertComment(api, m.number, renderComment(`merged ${short(m.sha)} in ${branch}: tested with ${members.map((x) => `#${x.number}`).join(' ')} on ${short(batch.head)}${link}.`, null))
      // The merge must sit right on the expected main: a push between the check and the merge stops the rest.
      const commit = sha ? await api.getCommit(sha) : null
      if (!commit || commit.parents[0] !== expected) {
        await sendBack(members.slice(i + 1), `the merge of #${m.number} did not land on ${short(expected)}`, true)
        break
      }
      expected = sha
    }
  } finally {
    try {
      await api.deleteRef(branch)
    } finally {
      if (merged.length) await api.dispatchWorkflow('ci.yml', 'main')
    }
  }
  record('batch-end', `${branch}: merged ${merged.map((m) => `#${m.number}`).join(' ') || 'nothing'}${merged.length < members.length ? `; ${members.length - merged.length} back on their own` : ''}`)
  if (batch.createdAt && merged.length) {
    const metric = `${merged.length} car(s) in ${Math.max(0, Math.round((now - time(batch.createdAt)) / 60_000))} min from build to merge`
    actions[actions.length - 1].metric = metric
    log(`batch: ${metric}`)
  }
}

/**
 * The run summary's throughput line for one merge: minutes since the car was labelled, and minutes its tested head
 * waited for CI (the train state's `since`). Null when neither is known.
 */
export function mergeMetric({ labeledAt, since, now }) {
  const minutes = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)) : null)
  const queued = minutes(labeledAt)
  const ci = minutes(since)
  if (queued === null && ci === null) return null
  return [queued === null ? null : `queued ${queued} min`, ci === null ? null : `${ci} min on its tested head`].filter(Boolean).join('; ')
}

/** How many of the highest-numbered train/batch-N branches are read to find the train's open batch. */
export const BATCH_REFS_READ = 5

/**
 * The batch branches worth reading, newest first: the train's own batch is always numbered after every batch
 * branch that existed when it was built, so it is among the highest numbers. Old manual-batch branches left on
 * origin (59 on 04/11) are then never read, one commit each, on every run.
 */
export function recentBatchRefs(refs, n = BATCH_REFS_READ) {
  const number = (ref) => Number(BATCH_REF_RE.exec(ref.name)?.[1] ?? -1)
  return refs
    .filter((ref) => number(ref) >= 0)
    .sort((a, b) => number(b) - number(a))
    .slice(0, n)
}

/** Drives an open batch, or builds one; true when the batch took this run. */
export async function runBatch(api, queue, { now, timeoutMinutes, log, actions, canStart, sleep }) {
  for (const ref of recentBatchRefs(await api.listBatchRefs())) {
    const batch = await readBatch(api, ref.name, ref.sha)
    if (!batch) continue
    await driveBatch(api, batch, queue, { now, timeoutMinutes, log, actions, sleep })
    return true
  }
  if (!canStart || queue.length < 2) return false
  return startBatch(api, queue, { log, actions })
}

/** Writes the train would make, logged and not made: for a dry run with a real token. */
export const WRITE_METHODS = ['createComment', 'updateComment', 'removeLabel', 'addLabel', 'updateBranch', 'cancelRun', 'rerunFailed', 'merge', 'dispatchWorkflow', 'createRef', 'deleteRef', 'mergeInto', 'postStatus']
export function dryRunApi(api, log) {
  const fake = { createRef: null, mergeInto: { sha: '0'.repeat(40) }, merge: { sha: '0'.repeat(40) } }
  return new Proxy(api, {
    get(target, key) {
      if (key === 'dryRun') return true
      if (!WRITE_METHODS.includes(key)) return target[key]
      return async (...args) => {
        log(`[dry run] ${String(key)} ${JSON.stringify(args).slice(0, 400)}`)
        if (key === 'createComment') return { id: 0, body: args[1] }
        return fake[key] ?? null
      }
    },
  })
}

/** The train's own comments: written with a workflow token (`byTrain`, see `listComments`), starting with the prefix. */
const trainComments = (comments) => comments.filter((c) => c.byTrain === true && typeof c.body === 'string' && c.body.startsWith(PREFIX))

/** Writes the train's comment, editing its previous one instead of adding another; unchanged text is not rewritten. */
export async function upsertComment(api, number, body) {
  const own = trainComments(await api.listComments(number))
  const previous = own[own.length - 1]
  if (!previous) return api.createComment(number, body)
  if (previous.body === body) return previous
  return api.updateComment(previous.id, body)
}

/** A GitHub refusal in a few words; a workflow file is the usual one, since GITHUB_TOKEN may not push those. */
function refusal(error) {
  const text = String(error?.message ?? error)
  if (error?.status === 409 && /\/merges/.test(text)) {
    return /merge conflict/i.test(text) ? 'it conflicts with main' : `GitHub answered 409 to the branch update: ${cleanName(text)}`
  }
  if (/workflow/i.test(text) && /permission/i.test(text)) return 'it changes a file in .github/workflows, which the train token may not push'
  return cleanName(text)
}

/** Everything `step` needs about one PR, read through the api. */
/** The commit status `npm run pr:ready` posts on a head that passed it (scripts/pr-ready.mjs). */
export const PR_READY_CONTEXT = 'pr:ready'

/** A merge commit the train made to bring a car up to date (updateBranch): its first parent is the car's own head. */
export function isTrainUpdate(commit) {
  const message = String(commit?.message ?? '')
  return commit?.parents?.length === 2 && /^Merge branch '/.test(message) && message.includes(SKIP_CI_NOTE)
}

/**
 * Whether the car's head must carry a green pr:ready, and whether it does (TECH LEAD's (b), 08/11). The local hook
 * checks pr:ready when the label is added, so only a head pushed AFTER the label needs the commit status here:
 * the author's newest commit (the train's own update merges skipped) dated after the labelling. Batch PRs and
 * commits from before the label are not checked. Returns { required, ok (true | false | null when unreadable), sha }.
 */
export async function prReadyCheck(api, pr, labeledAt) {
  if (!api.getCommit || !api.commitStatuses || !labeledAt) return { required: false }
  if (String(pr.headRef ?? '').startsWith(BATCH_PREFIX)) return { required: false }
  let commit = await api.getCommit(pr.headSha)
  for (let hop = 0; hop < 10 && isTrainUpdate(commit); hop++) commit = await api.getCommit(commit.parents[0])
  if (!commit?.date || time(commit.date) <= time(labeledAt)) return { required: false, sha: commit?.sha ?? pr.headSha }
  const statuses = (await api.commitStatuses(commit.sha)).filter(s => s.context === PR_READY_CONTEXT)
  const latest = statuses.sort((a, b) => time(b.createdAt) - time(a.createdAt))[0]
  return { required: true, ok: latest?.state === 'success', sha: commit.sha }
}

export async function loadInput(api, entry, { now, timeoutMinutes }) {
  const pr = await api.getPull(entry.number)
  if (!pr || pr.state !== 'open') return null
  // Unreadable (a network error) means wait, never a merge and never a drop.
  const prReady = await prReadyCheck(api, pr, entry.labeledAt ?? null).catch(() => ({ required: true, ok: null, sha: pr.headSha }))
  const [behindBy, changesRequested, runs, checks, requiredChecks, comments, labelerRole] = await Promise.all([
    api.behindBy(pr.headSha),
    api.changesRequested(entry.number),
    api.listRuns(pr.headSha),
    api.listChecks(pr.headSha),
    api.requiredChecks(),
    api.listComments(entry.number),
    // Fails closed: no labeler, or a role GitHub refuses to give, cannot queue a PR. A transient failure (OXE-404)
    // is no answer: the car waits and the next step asks again.
    entry.labeledBy
      ? api.collaboratorRole(entry.labeledBy).catch((error) => (transientLookupError(error) ? ROLE_UNREAD : null))
      : Promise.resolve(null),
  ])
  const own = trainComments(comments)
  // Fails closed: an error reading main's commits means the car is updated as usual.
  const docsOnlyBehind = behindBy > 0 ? (await api.docsOnlySince?.(pr.headSha).catch(() => false)) === true : false
  return {
    pr: {
      ...pr,
      changesRequested,
      labeledAt: entry.labeledAt ?? null,
      labeledBy: entry.labeledBy ?? null,
      labelerAllowed: labelerRole === ROLE_UNREAD ? null : LABELER_ROLES.has(labelerRole),
    },
    behindBy,
    docsOnlyBehind,
    runs,
    checks,
    trainRequiredChecks: TRAIN_REQUIRED_CHECKS,
    requiredChecks,
    trainState: parseTrainState(own[own.length - 1]?.body, now),
    prReady,
    now,
    timeoutMinutes,
  }
}

/**
 * Drives the queue: steps the oldest PR, and after a merge or an unlabel moves on to the next one. Stops at the
 * first PR it must wait for (or update), so only one PR at a time is being tested for a merge.
 */
export async function runTrain(
  api,
  {
    now = Date.now(),
    timeoutMinutes = DEFAULT_TIMEOUT_MINUTES,
    maxSteps = 10,
    log = () => {},
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    headPolls = 10,
    repo = null,
    base = 'main',
    holdWhenMainRed = false,
    // Off by default (and in the unit tests' fake API); main() turns it on unless MERGE_TRAIN_BATCHES is "false".
    batches = false,
  } = {},
) {
  const queue = orderQueue(await api.listQueue())
  const actions = []
  const drop = (entry) => {
    const at = queue.indexOf(entry)
    if (at !== -1) queue.splice(at, 1)
  }
  /** Takes the PR being stepped out of the queue, with the cause in the train's comment. */
  const leave = async (entry, cause) => {
    const message = `left the queue: ${cause}`
    actions.push({ type: 'unlabel', message, state: null, number: entry.number })
    log(`#${entry.number}: unlabel — ${message}`)
    await upsertComment(api, entry.number, renderComment(message, null))
    await api.removeLabel(entry.number)
    drop(entry)
  }
  // A release hold stops everything first. If the label cannot be read, the train holds too: a release outranks a
  // car, and the next run reads it again.
  const holds = queue.length && api.releaseHolds ? await api.releaseHolds().catch(() => [{ number: null, title: `the ${RELEASE_HOLD_LABEL} label could not be read` }]) : []
  if (holds.length) {
    const by = holds.map((hold) => (hold.number ? `#${hold.number} (${hold.title})` : hold.title)).join('; ')
    const message = `held by ${RELEASE_HOLD_LABEL}: ${by}. ${queue.length} car(s) keep their place; the train goes on in order once the label comes off.`
    actions.push({ type: 'hold', message })
    log(message)
    return actions
  }
  // While main is red (and the hold is on), only a car labelled fix-main by a maintainer moves, oldest first;
  // the others keep their place and get no comment: the hold is one line in the train's run summary.
  const health = holdWhenMainRed && queue.length ? mainHealth(await api.mainRuns().catch(() => null)) : { green: true }
  // One thing under test at a time: an open batch takes the run, and a new one starts only from a green main
  // with the queue's first car batchable.
  if (batches && (await runBatch(api, queue, { now, timeoutMinutes, log, actions, canStart: health.green, sleep }))) return actions
  const fixRoles = new Map()
  const fixer = async () => {
    for (const entry of queue) {
      if (!entry.fixMain || !entry.fixMainBy) continue
      if (!fixRoles.has(entry.fixMainBy)) fixRoles.set(entry.fixMainBy, await api.collaboratorRole(entry.fixMainBy).catch(() => null))
      if (FIX_MAIN_ROLES.has(fixRoles.get(entry.fixMainBy))) return entry
    }
    return null
  }
  while (actions.length < maxSteps) {
    const entry = health.green ? queue[0] : await fixer()
    if (!entry) {
      if (queue.length) {
        const message = `held: ${health.reason}. ${queue.length} car(s) wait; a car labelled ${FIX_MAIN_LABEL} by a maintainer goes first.`
        actions.push({ type: 'hold', message })
        log(message)
      } else actions.push({ type: 'idle', message: `no pull request is labelled ${LABEL}` })
      break
    }
    const input = await loadInput(api, entry, { now, timeoutMinutes })
    if (!input) {
      drop(entry)
      continue
    }
    const action = step(input)
    actions.push({ ...action, number: entry.number })
    log(`#${entry.number}: ${action.type} — ${action.message}`)

    if (action.type === 'unlabel') {
      await upsertComment(api, entry.number, renderComment(action.message, null))
      await api.removeLabel(entry.number)
      drop(entry)
      continue
    }
    if (action.type === 'update') {
      try {
        await api.updateBranch(entry.number, action.expectedHead)
      } catch (error) {
        // 422 with an expected_head_sha mismatch: the head moved, the next step sees it.
        if (error?.status === 422 && /expected head sha/i.test(String(error?.message))) continue
        await leave(entry, `GitHub refused to update the branch (${refusal(error)}). Merge main into it yourself and label it again.`)
        continue
      }
      // The update is asynchronous: dispatch only once the branch has its new head, or CI would test the old one.
      let state = action.state
      for (let poll = 0; poll < headPolls; poll++) {
        const fresh = await api.getPull(entry.number)
        if (fresh?.headSha && fresh.headSha !== action.expectedHead) {
          for (const file of action.dispatch) await api.dispatchWorkflow(file, input.pr.headRef)
          state = { ...state, head: fresh.headSha, dispatchedFor: fresh.headSha }
          // Runs still testing this PR's superseded heads only hold runner slots now.
          const stale = selectStaleRuns(await api.listBranchRuns(input.pr.headRef), {
            number: entry.number,
            headRef: input.pr.headRef,
            headSha: fresh.headSha,
            replacedHead: action.expectedHead,
            repo,
            base,
          })
          for (const id of stale) await api.cancelRun(id)
          if (stale.length) log(`#${entry.number}: cancelled ${stale.length} run(s) of superseded heads`)
          break
        }
        await sleep(3000)
      }
      // When the head did not move in time, the next run sees no CI on the new head and dispatches it then.
      await upsertComment(api, entry.number, renderComment(action.message, state))
      break
    }
    if (action.type === 'rerun') {
      await api.rerunFailed(action.runId)
      await upsertComment(api, entry.number, renderComment(action.message, action.state))
      break
    }
    if (action.type === 'dispatch') {
      for (const file of action.dispatch) await api.dispatchWorkflow(file, input.pr.headRef)
      await upsertComment(api, entry.number, renderComment(action.message, action.state))
      break
    }
    if (action.type === 'merge') {
      // Checked again right before merging: never merge on an old base. The merge itself pins the head SHA.
      if ((await api.behindBy(action.expectedHead)) > 0 && (await api.docsOnlySince?.(action.expectedHead).catch(() => false)) !== true) continue
      try {
        await api.merge(entry.number, action.expectedHead)
      } catch (error) {
        // 409: the head moved after the green run; the next step sees the new head.
        if (error?.status === 409) continue
        await leave(entry, `GitHub refused the merge (${refusal(error)}). It needs a merge by hand.`)
        continue
      }
      await upsertComment(api, entry.number, renderComment(action.message, null))
      // Throughput, for the run summary only: a field of the merge action, so the action list keeps its shape.
      const metric = mergeMetric({ labeledAt: input.pr.labeledAt, since: input.trainState?.since, now })
      if (metric) {
        actions[actions.length - 1].metric = metric
        log(`#${entry.number}: ${metric}`)
      }
      // A merge by GITHUB_TOKEN starts no push run on main, so main's CI is dispatched here.
      await api.dispatchWorkflow('ci.yml', 'main')
      // A merged batch PR (merge-batch.mjs) leaves its train/batch-N branch behind, and the repository does not
      // delete head branches: the train removes it, as its own batches do (#567 condition 4). Never a fork's.
      if (!input.pr.isFork && /^train\/batch-\d+$/.test(String(input.pr.headRef ?? ''))) {
        await api.deleteRef?.(input.pr.headRef).catch((error) => log(`#${entry.number}: ${input.pr.headRef} not deleted (${cleanName(String(error?.message ?? error))})`))
      }
      // The fix-main label covers one merge: a later push to that PR does not jump a held queue again.
      if (entry.fixMain) await api.removeLabel(entry.number, FIX_MAIN_LABEL)
      drop(entry)
      // The cars behind it are now behind main: served one by one, each would run the whole CI again. Ready cars with
      // no file in common ride one batch instead, from the main this merge made (21/11: no batch formed all day,
      // because a batch was only tried at the top of a run, before the merge).
      if (batches && health.green && queue.length >= 2 && (await startBatch(api, queue, { log, actions }))) break
      continue
    }
    if (action.type === 'wait') await upsertComment(api, entry.number, renderComment(action.message, action.state))
    break
  }
  return actions
}

/** The GitHub REST calls the train makes, with the workflow's GITHUB_TOKEN. */
export function createGitHubApi({ token, repo, base = 'main', fetchImpl = globalThis.fetch, apiUrl = 'https://api.github.com' }) {
  const request = async (method, path, body) => {
    const response = await fetchImpl(path.startsWith('http') ? path : `${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      const error = new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
      error.status = response.status
      throw error
    }
    return { data: response.status === 204 ? null : await response.json(), link: response.headers.get('link') ?? '' }
  }
  const paginate = async (path, pick = (d) => d) => {
    const items = []
    let next = path
    for (let page = 0; next && page < 20; page++) {
      const { data, link } = await request('GET', next)
      items.push(...pick(data))
      next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null
    }
    return items
  }
  const r = `/repos/${repo}`
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  /** This repository's own runs of the PR's code on `sha`: a fork's run on the same SHA never counts. */
  const ownRuns = async (sha) => {
    const runs = await paginate(`${r}/actions/runs?head_sha=${sha}&per_page=100`, (d) => d.workflow_runs)
    return runs.filter((run) => run.head_repository?.full_name === repo && COUNTED_EVENTS.has(run.event) && testsItsOwnHead(run))
  }
  return {
    async listQueue() {
      const issues = await paginate(`${r}/issues?state=open&labels=${encodeURIComponent(LABEL)}&per_page=100`)
      const entries = []
      for (const issue of issues.filter((i) => i.pull_request)) {
        const events = await paginate(`${r}/issues/${issue.number}/events?per_page=100`)
        const lastLabeled = (name) => events.filter((e) => e.event === 'labeled' && e.label?.name === name).at(-1)
        const last = lastLabeled(LABEL)
        const labelNames = (issue.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name))
        const fixMain = labelNames.includes(FIX_MAIN_LABEL)
        entries.push({
          number: issue.number,
          labeledAt: last?.created_at ?? null,
          labeledBy: last?.actor?.login ?? null,
          fixMain,
          noBatch: labelNames.includes(NO_BATCH_LABEL),
          // Who added fix-main last: only a maintainer's or an admin's label lets a car through a hold.
          fixMainBy: fixMain ? (lastLabeled(FIX_MAIN_LABEL)?.actor?.login ?? null) : null,
        })
      }
      return entries
    },
    /** Open issues and PRs labelled release-hold. */
    async releaseHolds() {
      const issues = await paginate(`${r}/issues?state=open&labels=${encodeURIComponent(RELEASE_HOLD_LABEL)}&per_page=100`)
      return issues.map((issue) => ({ number: issue.number, title: issue.title }))
    },
    async getPull(number) {
      let pr
      // GitHub computes mergeability on request; give it a moment before reporting "unknown".
      for (let attempt = 0; attempt < 3; attempt++) {
        pr = (await request('GET', `${r}/pulls/${number}`)).data
        if (pr.mergeable !== null) break
        await sleep(3000)
      }
      return {
        number,
        state: pr.state,
        draft: Boolean(pr.draft),
        isFork: pr.head?.repo?.full_name !== repo,
        headSha: pr.head.sha,
        headRef: pr.head.ref,
        mergeable: pr.mergeable,
        mergeableState: pr.mergeable_state,
        merged: pr.merged === true,
        mergeCommitSha: pr.merged === true ? (pr.merge_commit_sha ?? null) : null,
        changedFiles: pr.changed_files ?? null,
      }
    },
    async listFiles(number) {
      return (await paginate(`${r}/pulls/${number}/files?per_page=100`)).map((f) => f.filename)
    },
    async listBatchRefs() {
      const { data } = await request('GET', `${r}/git/matching-refs/heads/${BATCH_PREFIX}`)
      return (data ?? []).map((ref) => ({ name: ref.ref.replace(/^refs\/heads\//, ''), sha: ref.object?.sha })).filter((ref) => BATCH_REF_RE.test(ref.name))
    },
    async getCommit(sha) {
      if (!isSha(sha)) throw new Error('not a commit sha')
      const { data } = await request('GET', `${r}/git/commits/${sha}`)
      return { sha: data.sha, message: data.message, parents: (data.parents ?? []).map((p) => p.sha), date: data.committer?.date ?? null }
    },
    async commitStatuses(sha) {
      if (!isSha(sha)) throw new Error('not a commit sha')
      return (await paginate(`${r}/commits/${sha}/statuses?per_page=100`)).map((s) => ({ context: s.context, state: s.state, createdAt: s.created_at }))
    },
    async branchSha(name) {
      return (await request('GET', `${r}/git/ref/heads/${name.split('/').map(encodeURIComponent).join('/')}`)).data.object.sha
    },
    async mainSha() {
      return (await request('GET', `${r}/git/ref/heads/${encodeURIComponent(base)}`)).data.object.sha
    },
    async createRef(name, sha) {
      if (!BATCH_REF_RE.test(name) || !isSha(sha)) throw new Error(`refusing to create ${cleanName(name)}: not a batch branch`)
      await request('POST', `${r}/git/refs`, { ref: `refs/heads/${name}`, sha })
    },
    async deleteRef(name) {
      if (!BATCH_REF_RE.test(name)) throw new Error(`refusing to delete ${cleanName(name)}: not a batch branch`)
      try {
        await request('DELETE', `${r}/git/refs/heads/${name}`)
      } catch (error) {
        if (error.status !== 404 && error.status !== 422) throw error
      }
    },
    async mergeInto(name, sha, message) {
      // A merge commit into the batch branch; 204 (null) when the head is already in it.
      if (!BATCH_REF_RE.test(name) || !isSha(sha)) throw new Error(`refusing to merge into ${cleanName(name)}: not a batch branch`)
      return (await request('POST', `${r}/merges`, { base: name, head: sha, commit_message: message })).data
    },
    async postStatus(sha, { state, context, description, targetUrl }) {
      if (!isSha(sha) || context !== 'CI result' || state !== 'success') throw new Error('refusing to post that status')
      await request('POST', `${r}/statuses/${sha}`, { state, context, description, ...(targetUrl ? { target_url: targetUrl } : {}) })
    },
    async addLabel(number, label) {
      if (label !== NO_BATCH_LABEL) throw new Error(`refusing to add ${cleanName(label)}: not a train label`)
      await request('POST', `${r}/issues/${number}/labels`, { labels: [label] })
    },
    async behindBy(sha) {
      return (await request('GET', `${r}/compare/${base}...${sha}`)).data.behind_by
    },
    async docsOnlySince(sha) {
      // main's commits since the car's merge base, each with its own file list (a merge commit's against its first
      // parent). More than 20 commits, or a list GitHub cut short, is not checked: the car is updated instead.
      const { data } = await request('GET', `${r}/compare/${sha}...${base}`)
      const listed = data.commits ?? []
      if (!listed.length || listed.length !== data.total_commits || listed.length > 20) return false
      const listFiles = (files) => ({ files: files ?? [], truncated: !Array.isArray(files) || files.length >= 300 })
      const commits = []
      for (const commit of listed) commits.push(listFiles((await request('GET', `${r}/commits/${commit.sha}`)).data.files))
      // The net change from the merge base to main as well: it holds what a merge commit adds on its own, which
      // a merge commit's own file list may not show.
      commits.push(listFiles(data.files))
      return docsOnlyCommits(commits)
    },
    async changesRequested(number) {
      const reviews = await paginate(`${r}/pulls/${number}/reviews?per_page=100`)
      const latest = new Map()
      for (const review of reviews) if (review.state !== 'COMMENTED') latest.set(review.user?.login, review.state)
      return [...latest.values()].includes('CHANGES_REQUESTED')
    },
    async listRuns(sha) {
      return (await ownRuns(sha)).map((run) => ({
        // A run's `name` is its run-name ("PR #N · …", "Full check · …"), not the workflow's: identify it by path.
        // An unlisted workflow file is never one of the watched workflows, whatever it calls itself.
        name: workflowName(run.path, null),
        path: run.path,
        // OXE-404: a pull_request run of ci.yml is the light shape and never counts for a merge (lightPullRequestRun).
        event: run.event,
        headSha: run.head_sha,
        status: run.status,
        conclusion: run.conclusion,
        htmlUrl: run.html_url,
        createdAt: run.created_at,
        id: run.id,
        runAttempt: run.run_attempt,
      }))
    },
    /** OXE-141: re-runs only the failed jobs of a run (and the jobs that depend on them), as a new attempt. */
    async rerunFailed(id) {
      await request('POST', `${r}/actions/runs/${Number(id)}/rerun-failed-jobs`)
    },
    async listChecks(sha) {
      const [checks, runs] = await Promise.all([
        paginate(`${r}/commits/${sha}/check-runs?per_page=100`, (d) => d.check_runs),
        ownRuns(sha),
      ])
      // Only GitHub Actions' check runs, and only those of the runs that count (same check suite): another app with
      // checks:write, or a fork PR's Actions run on the same SHA, cannot post a passing check of the same name.
      const suites = new Set(runs.map((run) => run.check_suite_id).filter((id) => id != null))
      const counted = checks.filter((c) => c.app?.slug === ACTIONS_APP_SLUG && suites.has(c.check_suite?.id))
      const out = []
      for (const check of counted) {
        let failedStep = null
        if (check.status === 'completed' && !['success', 'skipped', 'neutral'].includes(check.conclusion)) {
          // An Actions check run's id is its job's id: the job lists the step that failed.
          try {
            const job = (await request('GET', `${r}/actions/jobs/${check.id}`)).data
            failedStep = job.steps?.find((s) => s.conclusion === 'failure')?.name ?? null
          } catch {
            failedStep = null
          }
        }
        out.push({
          name: check.name,
          headSha: check.head_sha,
          status: check.status,
          conclusion: check.conclusion,
          htmlUrl: check.html_url,
          startedAt: check.started_at,
          failedStep,
        })
      }
      return out
    },
    async requiredChecks() {
      try {
        // The branch endpoint shows protection's required checks to a contents:read token.
        const protection = (await request('GET', `${r}/branches/${base}`)).data.protection
        const status = protection?.required_status_checks ?? {}
        return [...new Set([...(status.contexts ?? []), ...(status.checks ?? []).map((c) => c.context)])]
      } catch {
        return []
      }
    },
    async mainRuns() {
      // main's own ci.yml runs: pushes and the train's "Full check · main" dispatches, never a packaged smoke or
      // a publish, or a dispatch that built another branch (testsItsOwnHead).
      const { data } = await request('GET', `${r}/actions/workflows/ci.yml/runs?branch=${encodeURIComponent(base)}&per_page=30`)
      return data.workflow_runs
        .filter((run) => run.head_branch === base && run.head_repository?.full_name === repo && (run.event === 'push' || run.event === 'workflow_dispatch') && testsItsOwnHead(run))
        .map((run) => ({ id: run.id, status: run.status, conclusion: run.conclusion, headSha: run.head_sha, htmlUrl: run.html_url, createdAt: run.created_at }))
    },
    async listComments(number) {
      const comments = await paginate(`${r}/issues/${number}/comments?per_page=100`)
      return comments.map((c) => ({
        id: c.id,
        body: c.body,
        // Written with a workflow's GITHUB_TOKEN; any other app or person never counts as the train.
        byTrain:
          c.user?.login === TRAIN_LOGIN && (c.performed_via_github_app == null || c.performed_via_github_app.id === ACTIONS_APP_ID),
      }))
    },
    async collaboratorRole(login) {
      // Both queue admission and fix-main require the owner's label, even if repository roles drift.
      if (login !== 'propagno') return null
      const data = (await request('GET', `${r}/collaborators/${encodeURIComponent(login)}/permission`)).data
      return data.role_name ?? data.permission ?? null
    },
    async createComment(number, body) {
      return (await request('POST', `${r}/issues/${number}/comments`, { body })).data
    },
    async updateComment(id, body) {
      return (await request('PATCH', `${r}/issues/comments/${id}`, { body })).data
    },
    async removeLabel(number, label = LABEL) {
      if (label !== LABEL && label !== FIX_MAIN_LABEL) throw new Error(`refusing to remove ${cleanName(label)}: not a train label`)
      try {
        await request('DELETE', `${r}/issues/${number}/labels/${encodeURIComponent(label)}`)
      } catch (error) {
        if (error.status !== 404) throw error
      }
    },
    async updateBranch(number, expectedHeadSha) {
      // Merges main into the branch like "Update branch" does, but with `[skip ci]` in the merge commit: GitHub then
      // creates no pull_request runs for the bot's push (they would only wait for approval and end action_required),
      // and the CI the train dispatches on that head is the one that counts. The skip only covers push and
      // pull_request runs, and only while this commit is the head: a person's next push runs CI as usual.
      const pr = (await request('GET', `${r}/pulls/${number}`)).data
      // Never write to a branch that is not this PR's own, open, non-base branch in this repository.
      if (pr.state !== 'open' || pr.head?.repo?.full_name !== repo || !pr.head?.ref || pr.head.ref === base) {
        const error = new Error('refusing to update: the pull request is closed, from a fork, or on the base branch')
        error.status = 403
        throw error
      }
      // Check-then-act, accepted for batch size 1: a push between this read and the POST gets main merged on
      // top of it. Harmless, since the head then changes, CI runs on it, and the merge pins the tested SHA.
      if (pr.head.sha !== expectedHeadSha) {
        const error = new Error('expected head sha no longer matches the branch')
        error.status = 422
        throw error
      }
      await request('POST', `${r}/merges`, {
        base: pr.head.ref,
        head: base,
        commit_message: `Merge branch '${base}' into ${pr.head.ref}\n\n${SKIP_CI_NOTE}`,
      })
    },
    async listBranchRuns(ref) {
      const { data } = await request('GET', `${r}/actions/runs?branch=${encodeURIComponent(ref)}&per_page=100`)
      return data.workflow_runs.map((run) => ({
        id: run.id,
        path: run.path,
        event: run.event,
        status: run.status,
        headSha: run.head_sha,
        headBranch: run.head_branch,
        headRepo: run.head_repository?.full_name ?? null,
        triggeringActor: run.triggering_actor?.login ?? null,
        pullRequests: (run.pull_requests ?? []).map((p) => p.number),
      }))
    },
    async cancelRun(id) {
      try {
        await request('POST', `${r}/actions/runs/${Number(id)}/cancel`)
      } catch (error) {
        // 409: the run finished in the meantime.
        if (error.status !== 409) throw error
      }
    },
    async merge(number, sha) {
      // `sha` makes GitHub refuse the merge if the head moved since the green run.
      return (await request('PUT', `${r}/pulls/${number}/merge`, { merge_method: 'merge', sha })).data
    },
    async dispatchWorkflow(file, ref) {
      if (!DISPATCHABLE_WORKFLOWS.includes(file)) throw new Error(`refusing to dispatch ${cleanName(file)}: not a train workflow`)
      await request('POST', `${r}/actions/workflows/${encodeURIComponent(file)}/dispatches`, { ref })
    },
  }
}

async function main() {
  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required')
  const minutes = Number(process.env.MERGE_TRAIN_TIMEOUT_MINUTES)
  const timeoutMinutes = Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_TIMEOUT_MINUTES
  // Off unless the repository variable turns it on (merge-train.yml): main can be red for a known reason.
  const holdWhenMainRed = process.env.MERGE_TRAIN_HOLD_WHEN_MAIN_RED === 'true'
  // Batches of docs- and tests-only cars: on unless the repository variable MERGE_TRAIN_BATCHES is "false".
  const batches = process.env.MERGE_TRAIN_BATCHES !== 'false'
  // --dry-run (or MERGE_TRAIN_DRY_RUN=true): reads with the token, logs every write instead of making it.
  const dryRun = process.argv.includes('--dry-run') || process.env.MERGE_TRAIN_DRY_RUN === 'true'
  const log = (line) => console.log(line)
  const api = dryRun ? dryRunApi(createGitHubApi({ token, repo }), log) : createGitHubApi({ token, repo })
  const actions = await runTrain(api, { timeoutMinutes, repo, holdWhenMainRed, batches, log, ...(dryRun ? { headPolls: 0 } : {}) })
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary) {
    const lines = actions.map((a) => `- ${a.number ? `#${a.number} ` : ''}**${a.type}**: ${a.message}${a.metric ? ` _(${a.metric})_` : ''}`)
    appendFileSync(summary, `### Merge train\n\n${lines.join('\n')}\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
