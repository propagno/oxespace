// Report the guard that refused Undo, never Git output or a path.
export const checkpointFailures = ['file-count', 'total-size', 'timeout', 'file-size', 'unsafe-path',
  'file-type', 'storage-full', 'storage-busy', 'access-denied', 'git-error', 'capture-error'] as const
type Failure = typeof checkpointFailures[number]

export class CheckpointLimitError extends Error {
  constructor(readonly reason: Failure, message: string) { super(message) }
}

export function checkpointFailure(error: unknown): Failure {
  if (error instanceof CheckpointLimitError) return error.reason
  if (!(error instanceof Error)) return 'capture-error'
  const { code, killed } = error as NodeJS.ErrnoException & { killed?: boolean }
  if (killed || code === 'ETIMEDOUT') return 'timeout'
  if (code === 'EACCES' || code === 'EPERM') return 'access-denied'
  if (code === 'ENOSPC' || code === 'SQLITE_FULL') return 'storage-full'
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') return 'storage-busy'
  return typeof code === 'number' ? 'git-error' : 'capture-error'
}
