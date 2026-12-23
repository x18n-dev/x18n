import type { BaselineSummary, Diagnostic, FixSummary, Reporter, ReportInput } from '@x18n/core'
import type { LoadedProject, Workspace } from '@x18n/node'
import type { Baseline, Located } from '../baseline'
import type { GlobalOptions } from '../context'
import { realpathSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import process from 'node:process'
import { errors } from '@x18n/core'
import { applyBaseline, createBaseline, readBaseline, writeBaseline } from '../baseline'
import { answer, cwd, displayPath, formatPlan, openWorkspace, out, useColor } from '../context'
import { migrateFlagIds } from '../legacy'

export interface CheckOptions extends GlobalOptions {
  readonly watch?: boolean | undefined
  readonly strict?: boolean | undefined
  readonly locale?: string | readonly string[] | undefined
  readonly only?: string | undefined
  readonly skip?: string | undefined
  readonly maxWarnings?: number | undefined
  readonly reporter?: string | readonly string[] | undefined
  readonly output?: string | readonly string[] | undefined
  readonly baseline?: string | undefined
  readonly updateBaseline?: boolean | undefined
  /** `--fix` applies safe fixes, `--fix=unsafe` also unsafe ones. */
  readonly fix?: boolean | string | undefined
  readonly dryRun?: boolean | undefined
}

function list(value: string | readonly string[] | undefined): string[] {
  return value === undefined
    ? []
    : [value].flat().flatMap(item => String(item).split(',')).map(item => item.trim()).filter(Boolean)
}

function migrateOptions(workspace: Workspace, options: CheckOptions): CheckOptions {
  const checkIds = workspace.projects.flatMap(loaded => loaded.project.checkIds)
  const reporterIds = workspace.projects.flatMap(loaded => [
    ...loaded.project.reporters.keys(),
  ])
  const only = migrateFlagIds(list(options.only), checkIds, '--only')
  const skip = migrateFlagIds(list(options.skip), checkIds, '--skip')
  const reporters = migrateFlagIds(list(options.reporter), reporterIds, '--reporter')
  return {
    ...options,
    ...options.only !== undefined
      ? {
          only: only.join(','),
        }
      : {},
    ...options.skip !== undefined
      ? {
          skip: skip.join(','),
        }
      : {},
    ...options.reporter !== undefined
      ? { reporter: reporters }
      : {},
  }
}

// `x18n:missing-translation` reports one diagnostic per key at the source locale and names the target locales only in its
// message (`"<key>" is missing in de, pt-BR.`). Baseline entries keep no fixes, so the message is all both paths have.
function missingLocales(message: string): string[] {
  const marker = ' is missing in '
  const at = message.lastIndexOf(marker)
  return at === -1
    ? []
    : message.slice(at + marker.length).replace(/\.$/, '').split(', ')
}

/** Whether this run reports a diagnostic (or a baseline entry), after `--locale`, `--only` and `--skip`. */
function reported(d: { readonly code: string, readonly locale?: string | undefined, readonly message: string }, options: CheckOptions): boolean {
  const locales = list(options.locale)
  const only = list(options.only)
  return (locales.length === 0 || d.locale === undefined || locales.includes(d.locale) || (d.code === 'x18n:missing-translation' && missingLocales(d.message).some(l => locales.includes(l))))
    && (only.length === 0 || only.includes(d.code))
    && !list(options.skip).includes(d.code)
}

/** `[files...]`, as posix paths relative to the workspace root; `undefined` when the run reports every file. */
type Scope = ReadonlySet<string> | undefined

function scopeOf(workspace: Workspace, files: readonly string[]): Scope {
  // `process.cwd()` is the physical path, so a symlinked directory in an argument would not match otherwise.
  const absolute = (file: string): string => {
    const path = resolve(cwd(), file)
    try {
      return realpathSync(path)
    }
    catch {
      return path
    }
  }
  return files.length === 0
    ? undefined
    : new Set(files.map(file => relative(workspace.root, absolute(file)).replace(/\\/g, '/')))
}

/** Whether the run reports a path. A diagnostic without a location stays: no file holds it. */
function inScope(scope: Scope, path: string | undefined): boolean {
  return scope === undefined || path === undefined || scope.has(path)
}

/** The path of a diagnostic, posix and relative to the workspace root; `undefined` when it has no location. */
function pathOf(workspace: Workspace, loaded: LoadedProject, path: string | undefined): string | undefined {
  return path === undefined
    ? undefined
    : relative(workspace.root, join(loaded.root, path)).replace(/\\/g, '/') || '.'
}

function filterDiagnostics(diagnostics: readonly Diagnostic[], options: CheckOptions, inFiles: (diagnostic: Diagnostic) => boolean = () => true): Diagnostic[] {
  return diagnostics
    .filter(d => inFiles(d) && reported(d, options))
    .map(d => options.strict && d.severity === 'warning'
      ? { ...d, severity: 'error' as const }
      : d)
}

/** The reported diagnostics of every project, with the path the baseline knows each one by. */
function locate(workspace: Workspace, options: CheckOptions, scope: Scope): (Located & { readonly project: LoadedProject })[] {
  return workspace.projects.flatMap((loaded) => {
    return filterDiagnostics(loaded.project.analyze().diagnostics, options, d => inScope(scope, pathOf(workspace, loaded, d.location?.path))).map(diagnostic => ({
      project: loaded,
      path: pathOf(workspace, loaded, diagnostic.location?.path ?? '') ?? '.',
      diagnostic,
    }))
  })
}

type Fixes = ReadonlyMap<LoadedProject, FixSummary>

function reportInputs(workspace: Workspace, options: CheckOptions, scope: Scope, baseline: Baseline | undefined, fixes?: Fixes): { inputs: ReportInput[], summary: BaselineSummary | undefined } {
  const located = locate(workspace, options, scope)
  const applied = baseline && applyBaseline(located, baseline, entry => inScope(scope, entry.path) && reported(entry, options))
  const kept = applied?.kept ?? located
  const inputs = workspace.projects.map((loaded: LoadedProject) => {
    const analysis = loaded.project.analyze()
    const diagnostics = kept.filter(item => item.project === loaded).map(item => item.diagnostic)
    return {
      project: loaded.name,
      text: (path: string) => loaded.project.text(path),
      diagnostics,
      coverage: analysis.coverage,
      summary: {
        errors: diagnostics.filter(d => d.severity === 'error').length,
        warnings: diagnostics.filter(d => d.severity === 'warning').length,
        infos: diagnostics.filter(d => d.severity === 'info' || d.severity === 'hint').length,
        files: new Set(diagnostics.flatMap(d => d.location
          ? [d.location.path]
          : [])).size,
      },
      fix: fixes?.get(loaded),
    }
  })
  return { inputs, summary: applied && { suppressed: applied.suppressed, fixed: applied.fixed } }
}

/** History costs a git walk, so it loads only when `x18n:stale-translation` runs. */
function needsHistory(loaded: LoadedProject, options: CheckOptions): boolean {
  const setting = loaded.project.config.checks['x18n:stale-translation']
  const level = typeof setting === 'string'
    ? setting
    : setting?.[0]
  const only = list(options.only)
  return level !== 'off' && (only.length === 0 || only.includes('x18n:stale-translation')) && !list(options.skip).includes('x18n:stale-translation')
}

async function report(workspace: Workspace, options: CheckOptions, scope: Scope, baseline: Baseline | undefined, fixes?: Fixes): Promise<number> {
  const { inputs, summary } = reportInputs(workspace, options, scope, baseline, fixes)
  const reporterIds = list(options.reporter)
  const ids = reporterIds.length
    ? reporterIds
    : [
        options.json ? 'x18n:json' : 'x18n:pretty',
      ]
  const outputs = list(options.output)
  const available: ReadonlyMap<string, Reporter> = workspace.projects[0]?.project.reporters ?? new Map()
  const roots = new Map(workspace.projects.map(p => [p.name, p.root]))
  for (const [i, id] of ids.entries()) {
    const reporter = available.get(id)
    if (!reporter) {
      throw errors.X18N0001({ issue: `unknown reporter "${id}" (${[
        ...available.keys(),
      ].join(', ')})` })
    }
    const text = await reporter.report(inputs, {
      color: !outputs[i] && useColor(options) && id === 'x18n:pretty',
      displayPath: (path, project) => displayPath(roots.get(project) ?? '', path),
      baseline: summary,
    })
    if (outputs[i])
      await writeFile(outputs[i]!, text)
    else if (text)
      process.stdout.write(text)
  }
  const errorCount = inputs.reduce((sum, input) => sum + input.summary.errors, 0)
  const warnings = inputs.reduce((sum, input) => sum + input.summary.warnings, 0)
  const tooManyWarnings = options.maxWarnings !== undefined && warnings > Number(options.maxWarnings)
  return errorCount > 0 || tooManyWarnings
    ? 1
    : 0
}

/** The baseline file: `--baseline <file>` from the cwd, else `.x18n/check-baseline.json` in the workspace root. */
function baselineFile(workspace: Workspace, options: CheckOptions): string {
  return options.baseline === undefined
    ? join(workspace.root, '.x18n', 'check-baseline.json')
    : resolve(cwd(), String(options.baseline))
}

/**
 * Writes the diagnostics this run reports into the baseline. Entries that `--only`, `--skip` or `--locale` leave
 * out stay as they are.
 */
async function updateBaseline(workspace: Workspace, options: CheckOptions, scope: Scope, file: string, previous: Baseline | undefined): Promise<Baseline> {
  const baseline = createBaseline(locate(workspace, options, scope), previous?.diagnostics.filter(entry => !reported(entry, options) || !inScope(scope, entry.path)))
  await writeBaseline(file, baseline)
  const count = baseline.diagnostics.reduce((sum, entry) => sum + entry.count, 0)
  process.stderr.write(`Wrote ${count} ${count === 1
    ? 'diagnostic'
    : 'diagnostics'} to the baseline ${relative(cwd(), file).replace(/\\/g, '/')}.\n`)
  return baseline
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1
    ? ''
    : 's'}`
}

/** `--fix` or `--fix=unsafe`; anything else is refused before the workspace loads. */
function fixLevel(options: CheckOptions): 'safe' | 'unsafe' | undefined {
  if (options.fix === undefined || options.fix === false) {
    if (options.dryRun)
      throw errors.X18N4008({ reason: '--dry-run previews fixes; pass it with --fix' })
    return undefined
  }
  if (options.fix !== true && options.fix !== 'unsafe')
    throw errors.X18N4008({ reason: `--fix takes no value or "unsafe", not "${String(options.fix)}"` })
  if (options.watch)
    throw errors.X18N4008({ reason: '--fix writes once; leave out --watch' })
  return options.fix === true
    ? 'safe'
    : 'unsafe'
}

/**
 * Plans the fixes of the diagnostics this run reports (after `--locale`, `--only` and `--skip`, before the baseline) and
 * applies them, or prints them with `--dry-run`. The summary goes to stderr, so stdout keeps only the report.
 */
async function fix(workspace: Workspace, options: CheckOptions, scope: Scope, level: 'safe' | 'unsafe'): Promise<Fixes> {
  const fixes = new Map<LoadedProject, FixSummary>()
  for (const loaded of workspace.projects) {
    const diagnostics = filterDiagnostics(loaded.project.analyze().diagnostics, options, d => inScope(scope, pathOf(workspace, loaded, d.location?.path)))
    const { plan, fixed, skipped } = loaded.project.planFixes(diagnostics, {
      unsafe: level === 'unsafe',
    })
    const files = plan.changes.map(change => change.path)
    if (!options.dryRun && plan.changes.length > 0)
      await loaded.project.apply(plan, { answers: await answer(plan, options) })
    fixes.set(loaded, {
      applied: !options.dryRun,
      fixed: fixed.length,
      skipped: skipped.length,
      files,
      warnings: plan.warnings,
    })
    if (options.json)
      continue
    const lines: string[] = []
    if (options.dryRun && plan.changes.length > 0)
      lines.push(formatPlan(loaded.project, loaded.root, plan))
    else
      lines.push(...plan.warnings.map(w => `warning: ${w}`))
    const prefix = workspace.projects.length > 1
      ? `${loaded.name}: `
      : ''
    const count = `${plural(fixed.length, 'problem')} in ${plural(files.length, 'file')}`
    lines.push(`${prefix}${fixed.length === 0
      ? 'No problems to fix.'
      : options.dryRun
        ? `Would fix ${count} (dry run).`
        : `Fixed ${count}.`}`)
    if (skipped.length > 0) {
      lines.push(`${prefix}${plural(skipped.length, 'problem')} only ${skipped.length === 1
        ? 'has'
        : 'have'} an unsafe fix; run with --fix=unsafe to apply ${skipped.length === 1
        ? 'it'
        : 'them'}.`)
    }
    process.stderr.write(`${lines.join('\n')}\n`)
  }
  return fixes
}

export async function check(files: readonly string[], options: CheckOptions): Promise<number> {
  const level = fixLevel(options)
  const workspace = await openWorkspace(options)
  const migrated = migrateOptions(workspace, options)
  const scope = scopeOf(workspace, files)
  await Promise.all(workspace.projects.filter(loaded => needsHistory(loaded, migrated)).map(async (loaded) => {
    await loaded.project.loadHistory({ watch: migrated.watch })
    return loaded.host.flush()
  }))
  const fixes = level && await fix(workspace, migrated, scope, level)
  const file = baselineFile(workspace, migrated)
  // An invalid file is no reason to refuse writing a new one.
  let baseline = await readBaseline(file).catch((error: unknown) => {
    if (migrated.updateBaseline)
      return undefined
    throw error
  })
  if (migrated.updateBaseline)
    baseline = await updateBaseline(workspace, migrated, scope, file, baseline)
  const code = await report(workspace, migrated, scope, baseline, fixes)
  if (!migrated.watch)
    return code
  const rerun = async (): Promise<void> => {
    if (process.stdout.isTTY)
      process.stdout.write('\u001Bc')
    out(`[${new Date().toLocaleTimeString()}] File change detected. Checking...\n`)
    await report(workspace, migrated, scope, baseline)
  }
  for (const loaded of workspace.projects) {
    loaded.project.watch()
    loaded.project.onChange(() => void rerun())
  }
  out('\nWatching for file changes.')
  return new Promise(() => {})
}
