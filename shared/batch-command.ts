export type BatchKind = 'build' | 'typecheck' | 'test'

// Only an admission hint. Do not tokenize shell syntax, rewrite a command or infer trust.
// A package script named "test" might start a watcher, so require an explicit finite runner.
export function batchKind(command: string | readonly string[]): BatchKind | undefined {
  const words = typeof command === 'string' ? command.trim().split(/[ \t]+/) : command
  if (!words.length || words.length > 5 || words.some(arg => !/^[a-zA-Z0-9-]+$/.test(arg))) return
  const line = words.join(' ')
  if (/^(?:npm|pnpm|yarn) run build$/.test(line) || /^cargo build(?: --release)?$/.test(line)) return 'build'
  if (/^(?:npm|pnpm|yarn) run typecheck$/.test(line) || /^cargo check(?: --release)?$/.test(line)
    || /^(?:(?:npx --no-install|pnpm exec|yarn) )?tsc --noEmit$/.test(line)) return 'typecheck'
  if (/^cargo test(?: --release)?$/.test(line) || /^(?:(?:npx --no-install|pnpm exec|yarn) )?vitest run$/.test(line)) return 'test'
}
