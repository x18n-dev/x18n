import type { ErrorCode } from '@x18n/core'
import type { GlobalOptions } from './runtime'
import process from 'node:process'
import { styleText } from 'node:util'
import { envelope, isX18nError, toErrorInfo } from '@x18n/core'
import { formatDiagnostic } from 'nostics'
import { ansiFormatter } from 'nostics/formatters/ansi'
import { out, useColor } from './runtime'

const paint = (format: Parameters<typeof styleText>[0]) => (text: string): string => styleText(format, text, { validateStream: false })
const formatColored = ansiFormatter({
  red: paint('red'),
  yellow: paint('yellow'),
  cyan: paint('cyan'),
  gray: paint('gray'),
  bold: paint('bold'),
  dim: paint('dim'),
})

/** Exit code for an error code: 2 usage or config, 3 decision needed, 4 stale plan, 1 otherwise. */
export function exitCodeFor(code: ErrorCode): number {
  if (code === 'X18N4003')
    return 3
  if (code === 'X18N4004')
    return 4
  return /^X18N[01]/.test(code)
    ? 2
    : 1
}

/** Errors without an x18n code exit with 2. */
function exitCodeOf(error: unknown): number {
  return isX18nError(error)
    ? exitCodeFor(error.code)
    : 2
}

/** Prints an error as the JSON error envelope. */
export function reportParseErrorJson(command: string, error: unknown): void {
  out(JSON.stringify(envelope(command, null, [], [
    toErrorInfo(error),
  ]), null, 2))
}

/** Prints a command error in JSON or human form and sets `process.exitCode`. */
export function reportCommandError(command: string, error: unknown, options: GlobalOptions): void {
  if (options.json) {
    reportParseErrorJson(command, error)
  }
  else if (isX18nError(error)) {
    process.stderr.write(`${(useColor(options)
      ? formatColored
      : formatDiagnostic)(error)}\n`)
  }
  else {
    process.stderr.write(`${error instanceof Error && process.env.DEBUG
      ? error.stack
      : `error: ${toErrorInfo(error).why}`}\n`)
  }
  process.exitCode = exitCodeOf(error)
}
