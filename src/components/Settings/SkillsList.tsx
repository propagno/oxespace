import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useSkillStore } from '../../store/skill.store'
import { Badge, copyText, EmptyState, ErrorState, IconButton, InfoHint, LoadingState, Panel, TextField } from '../../ui'
import styles from './ToolsSettings.module.css'

const CODE_TOKEN_RE = /(~\/\.oxe\/skills|\.oxe\/skills|(?<=\s)\/(?=\.))/g
const IS_CODE_TOKEN = /^(~\/\.oxe\/skills|\.oxe\/skills|\/)$/

function renderWithCode(text: string): ReactNode {
  return text.split(CODE_TOKEN_RE).map((part, index) =>
    IS_CODE_TOKEN.test(part) ? <code key={index}>{part}</code> : part
  )
}

/**
 * Settings › MCP and Skills › Skills tab: scannable cards with slash-command copy and quick filter.
 */
export function SkillsList(): ReactElement {
  const { t } = useTranslation('settings')
  const skills = useSkillStore((s) => s.skills)
  const loaded = useSkillStore((s) => s.loaded)
  const loading = useSkillStore((s) => s.loading)
  const error = useSkillStore((s) => s.error)
  const refresh = useSkillStore((s) => s.refresh)
  const [filter, setFilter] = useState('')
  const canRead = typeof window.oxe?.skill?.list === 'function'
  useEffect(() => { if (!loaded && canRead) void refresh() }, [loaded, canRead, refresh])
  const title = t('tools.skillsList.title')
  const needle = filter.trim().toLowerCase()
  const visible = needle
    ? skills.filter(skill => `${skill.name} ${skill.description ?? ''}`.toLowerCase().includes(needle))
    : skills

  return <Panel className={styles.group} label={title} title={<span className="settings-title-row">{title}<InfoHint field={title} content={renderWithCode(t('tools.skillsList.intro'))} /></span>} actions={skills.length > 0 ? <Badge intent="info">{skills.length}</Badge> : undefined}>
    {skills.length > 3 && (
      <div className={styles.skillsToolbar}>
        <TextField
          className={styles.skillsFilter}
          aria-label={title}
          placeholder={t('liveStudios.skills.filterPlaceholder')}
          value={filter}
          onChange={e => setFilter(e.currentTarget.value)}
        />
      </div>
    )}
    {error ? <ErrorState compact title={t('tools.skillsList.loadFailed')} message={error} onRetry={canRead ? () => void refresh() : undefined} />
      : !loaded && loading ? <LoadingState label={t('tools.skillsList.loading')} />
        : visible.length ? <ul className={styles.skillsGrid} aria-label={title}>
          {visible.map((skill) => {
            const cmd = `/skill ${skill.name}`
            return <li key={`${skill.source}:${skill.name}`} className={styles.skillCard}>
              <div className={styles.skillHead}>
                <code className={styles.toolName} title={skill.filePath}>{skill.name}</code>
                <span className={styles.skillActions}>
                  <Badge>{t(`tools.skillsList.scope.${skill.source}`)}</Badge>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={cmd}
                    title={cmd}
                    icon={<Copy size={12} aria-hidden="true" />}
                    onClick={() => void copyText(cmd, skill.name, `${cmd}`)}
                  />
                </span>
              </div>
              <p className={styles.skillDesc}>{skill.description || t('tools.skillsList.noDescription')}</p>
            </li>
          })}
        </ul>
          : <EmptyState compact title={t('tools.skillsList.empty')}>{renderWithCode(t('tools.skillsList.emptyBody'))}</EmptyState>}
  </Panel>
}
