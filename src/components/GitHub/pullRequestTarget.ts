import type { GitHubWorkspaceStatus } from '../../../shared/types/github'
import type { GitControlStatus } from '../../../shared/types/git'

// This checks the destination only. Authorization still belongs to the provider.
export function pullRequestTarget(local: GitControlStatus, remote: GitHubWorkspaceStatus): string | null {
  const { cli, repository } = remote
  if (!remote.isGitRepository || !cli.available || cli.pending || !cli.authenticated || !cli.user ||
    cli.host !== 'github.com' || !repository.detected || !repository.fullName || !repository.remoteName ||
    !local.branch || local.error || local.branch !== remote.branch ||
    local.upstream !== repository.remoteName + '/' + local.branch) return null
  return [cli.user, cli.host + '/' + repository.fullName, local.branch].join(' · ')
}
