import { describe, expect, it } from 'vitest'
import { previewApprovalFailure } from '../../electron/main/services/browser-preview/preview-grants'

describe('Browser approval feedback', () => {
  it('only attributes an explicit decision to the user', () => {
    expect(previewApprovalFailure('user')).toBe('User declined browser action')
    for (const source of ['native', 'timeout', 'cancelled', 'refused', undefined] as const) {
      expect(previewApprovalFailure(source)).not.toMatch(/user declined/i)
    }
  })
  it('distinguishes access lost during login from approval expiry', () => {
    expect(previewApprovalFailure('cancelled')).toContain('cancelled')
    expect(previewApprovalFailure('timeout')).toContain('expired')
  })
})
