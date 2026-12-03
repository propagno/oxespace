import { useMemo, useState, type ReactElement } from 'react'
import { CheckCircle2, ShieldAlert, ShieldBan, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PolicyView } from '../../../shared/policy'
import { Badge, Button, TextField } from '../../ui'
import styles from './PolicyTrustStudio.module.css'

type VerdictKind = 'allow' | 'approve' | 'deny'

interface SimulationVerdict {
  kind: VerdictKind
  reasonKey: 'reasonEmpty' | 'reasonPolicyDeny' | 'reasonGuardrail' | 'reasonApprove' | 'reasonAllow'
  params?: { action: string; resource: string }
}

const SAMPLE_ACTIONS = [
  'npm test',
  'git push --force',
  'DROP TABLE users',
  'cat .env',
  'rm -rf /'
] as const

function evaluateAction(command: string, policy: PolicyView | null): SimulationVerdict {
  const clean = command.trim()
  const lower = clean.toLowerCase()
  if (!clean) return { kind: 'allow', reasonKey: 'reasonEmpty' }

  // Check active policy deny rules first.
  const allRules = policy?.sources.flatMap(source => source.rules) ?? []
  const matchedDeny = allRules.find(rule =>
    rule.effect === 'deny' && (
      lower.includes(rule.resource.toLowerCase()) ||
      lower.includes(rule.action.toLowerCase())
    )
  )
  if (matchedDeny) {
    return { kind: 'deny', reasonKey: 'reasonPolicyDeny', params: { action: matchedDeny.action, resource: matchedDeny.resource } }
  }

  // Built-in critical guardrails.
  if (/(rm\s+-rf\s+\/|format\s+c:|mkfs\.|:\(\)\{)/i.test(clean) || /\b\.env\b|id_rsa|secrets?\b/i.test(lower)) {
    return { kind: 'deny', reasonKey: 'reasonGuardrail' }
  }

  if (/(git\s+push|drop\s+table|delete\s+from|truncate\s+|deploy|release|npm\s+publish)/i.test(clean)) {
    return { kind: 'approve', reasonKey: 'reasonApprove' }
  }

  return { kind: 'allow', reasonKey: 'reasonAllow' }
}

/**
 * Visual Autonomy Dial + live "What if an agent tries...?" policy simulator
 * embedded in Settings › Approvals and safety.
 */
export function PolicyTrustStudio({ policy }: { policy: PolicyView | null }): ReactElement {
  const { t } = useTranslation('settings')
  const [probe, setProbe] = useState<string>('git push --force')

  const denyCount = useMemo(
    () => (policy?.sources.reduce((sum, src) => sum + src.rules.filter(r => r.effect === 'deny').length, 0) ?? 0),
    [policy]
  )
  const posture = denyCount >= 3 ? 'strict' : denyCount >= 1 ? 'copilot' : 'balanced'
  const verdict = useMemo(() => evaluateAction(probe, policy), [probe, policy])

  return (
    <div className={styles.studio} data-testid="policy-trust-studio">
      <div className={styles.dialRow}>
        <div className={styles.dialMeta}>
          <ShieldCheck size={15} aria-hidden="true" className={styles.dialIcon} />
          <strong>{t('liveStudios.policy.postureTitle')}</strong>
        </div>
        <div className={styles.zones} aria-label={t('liveStudios.policy.zonesLabel')}>
          <span className={styles.zone} data-active={posture === 'strict' ? 'true' : undefined}>
            {t('liveStudios.policy.observer')}
          </span>
          <span className={styles.zone} data-active={posture === 'copilot' ? 'true' : undefined}>
            {t('liveStudios.policy.copilot')}
          </span>
          <span className={styles.zone} data-active={posture === 'balanced' ? 'true' : undefined}>
            {t('liveStudios.policy.beltedAuto')}
          </span>
        </div>
      </div>

      <div className={styles.simulator}>
        <TextField
          label={t('liveStudios.policy.simulatorLabel')}
          value={probe}
          onChange={e => setProbe(e.currentTarget.value)}
          placeholder={t('liveStudios.policy.placeholder')}
          data-testid="policy-simulator-input"
        />
        <div className={styles.chips}>
          {SAMPLE_ACTIONS.map(cmd => (
            <Button
              key={cmd}
              size="sm"
              variant={probe === cmd ? 'secondary' : 'ghost'}
              onClick={() => setProbe(cmd)}
            >
              <code>{cmd}</code>
            </Button>
          ))}
        </div>
        <div className={styles.verdict} data-verdict={verdict.kind} data-testid="policy-simulator-verdict">
          <Badge intent={verdict.kind === 'allow' ? 'success' : verdict.kind === 'approve' ? 'warning' : 'danger'}>
            {verdict.kind === 'allow' ? <CheckCircle2 size={12} aria-hidden="true" />
              : verdict.kind === 'approve' ? <ShieldAlert size={12} aria-hidden="true" />
                : <ShieldBan size={12} aria-hidden="true" />}
            {verdict.kind === 'allow' ? t('liveStudios.policy.allowed')
              : verdict.kind === 'approve' ? t('liveStudios.policy.approve')
                : t('liveStudios.policy.blocked')}
          </Badge>
          <span>{t(`liveStudios.policy.${verdict.reasonKey}`, verdict.params)}</span>
        </div>
      </div>
    </div>
  )
}
