import process from 'node:process'

export interface GlobalOptions {
  readonly root?: string | undefined
  readonly config?: string | undefined
  readonly project?: string | undefined
  readonly json?: boolean | undefined
  readonly cache?: boolean | undefined
  readonly yes?: boolean | undefined
  readonly daemon?: boolean | undefined
}

export const cwd = (): string => process.cwd()

export function useColor(options: GlobalOptions): boolean {
  if (options.json || process.env.NO_COLOR)
    return false
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0')
    return true
  return process.stdout.isTTY === true
}

export function out(text: string): void {
  process.stdout.write(text.endsWith('\n')
    ? text
    : `${text}\n`)
}

/** Stands for a lone `-` argument (stdin). */
export const stdinArg = '\u0000stdin'
