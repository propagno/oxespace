// OXE-562: the failure card speaks of usage and its reset only for a quota failure (usage, rate-limit).
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { ThreadFailure } from '../../shared/types/thread'
import { ThreadFailureCard } from '../../src/components/Threads/ThreadFailureCard'
import { changeLanguage } from '../../src/i18n'

const NOT_RECORDED = 'Usage and reset time were not recorded for this failure.'
const failure = (code: ThreadFailure['code'], message: string, detail?: string): ThreadFailure => ({ id: `f-${code}`, occurredAt: 1_790_000_000_000, code, message, ...(detail ? { detail } : {}) })
const card = (value: ThreadFailure) => render(<ThreadFailureCard event={{ type: 'completed', status: 'failed', failure: value }} latest />)

beforeAll(async () => { await changeLanguage('en') })
afterEach(cleanup)

describe('OXE-562 · usage wording on the failure card', () => {
  it.each([
    ['network', failure('network', 'The connection to the provider was lost.', 'ECONNRESET')],
    ['context', failure('context', 'The conversation exceeded the model context window.')],
    ['unknown', failure('unknown', 'Claude Code exited with code 1.')],
    ['server', failure('server', 'The provider returned an error.')]
  ])('usage and reset wording appears only on quota failures (%s)', (_code, value) => {
    const { container } = card(value)
    expect(screen.queryByText(NOT_RECORDED)).not.toBeInTheDocument()
    expect(container.querySelector('.thread-failure-note')).toBeNull()
  })

  it('a rate limit without usage data still says usage was not recorded', () => {
    card(failure('rate-limit', 'The provider is limiting requests.', 'HTTP 429: rate_limit_error'))
    expect(screen.getByText(NOT_RECORDED)).toBeVisible()
  })

  it('a usage failure without usage data says it too', () => {
    card(failure('usage', 'Your session usage is exhausted.'))
    expect(screen.getByText(NOT_RECORDED)).toBeVisible()
  })
})
