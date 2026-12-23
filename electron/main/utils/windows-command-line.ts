/**
 * OXE-544 · One command line for cmd.exe, each part escaped, for the few spawns that need a shell on Windows (an npm
 * `.cmd` shim, or a bare name only PATHEXT resolves). Node's `shell: true` with an argument array only joins the parts
 * with spaces (DEP0190 since Node 24): a path with a space splits, and `&`, `|` or `%` in an argument reach cmd.exe as
 * syntax. Here the caller passes this string with no arguments and `shell: true`, so Node hands cmd.exe exactly it.
 * The rules are cross-spawn's (MIT): the CRT's quoting for the program's argv, then a caret before every cmd.exe
 * metacharacter, twice for a shim under node_modules/.bin, which cmd parses once more.
 */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g
const LOCAL_BIN_SHIM = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i

/** One argument, quoted for the CRT and escaped for cmd.exe. */
export function escapeWindowsCmdArgument(argument: string, doubleEscape = false): string {
  let value = `${argument}`
    // Backslashes before a quote double, and the quote is escaped; backslashes at the end double (a quote follows).
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1')
  value = `"${value}"`.replace(CMD_META, '^$1')
  return doubleEscape ? value.replace(CMD_META, '^$1') : value
}

/** The program, escaped for cmd.exe (a path with spaces stays one word). */
export function escapeWindowsCmdCommand(command: string): string {
  return command.replace(CMD_META, '^$1')
}

/** `command` and `args` as one cmd.exe command line, for `spawn(line, [], { shell: true })` on Windows. */
export function windowsCmdLine(command: string, args: readonly string[]): string {
  const doubleEscape = LOCAL_BIN_SHIM.test(command)
  return [escapeWindowsCmdCommand(command), ...args.map(arg => escapeWindowsCmdArgument(arg, doubleEscape))].join(' ')
}

/**
 * What to hand spawn/execFile: on Windows with a shell, one escaped command line and no arguments; otherwise the
 * command and its arguments as they are, with no shell.
 */
export function shellSafeInvocation(command: string, args: readonly string[], useShell: boolean, platform: NodeJS.Platform = process.platform): { file: string; args: string[]; shell: boolean } {
  if (!useShell || platform !== 'win32') return { file: command, args: [...args], shell: false }
  return { file: windowsCmdLine(command, args), args: [], shell: true }
}
