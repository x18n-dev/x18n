import type { LoadedProject, Workspace } from '@x18n/node'
import type { GlobalOptions } from '../context'
import process from 'node:process'
import { errors } from '@x18n/core'
import { openWorkspace, out, printJson } from '../context'

export interface TypegenOptions extends GlobalOptions {
  readonly watch?: boolean | undefined
}

interface TypegenReport {
  readonly name: string
  readonly path: string
  readonly written: boolean
}

function configuredProjects(workspace: Workspace): LoadedProject[] {
  return workspace.projects.filter(loaded => loaded.project.config.typegen.enabled)
}

function activeProjects(projects: readonly LoadedProject[]): LoadedProject[] {
  return projects.filter(loaded => loaded.project.typegenEnabled)
}

async function generate(projects: readonly LoadedProject[]): Promise<TypegenReport[]> {
  const reports: TypegenReport[] = []
  for (const loaded of projects) {
    const result = loaded.project.typegen()
    if (!result)
      throw errors.X18N0001({ issue: `${loaded.name}: no plugin provides a typegen target` })
    const written = result.stale
    if (written)
      await loaded.project.writeTypegen()
    reports.push({
      name: loaded.name,
      path: result.path,
      written,
    })
  }
  return reports
}

function print(reports: readonly TypegenReport[], options: TypegenOptions): void {
  if (options.json) {
    printJson('typegen', { projects: reports })
    return
  }
  for (const report of reports) {
    const prefix = reports.length > 1
      ? `${report.name}: `
      : ''
    out(`${prefix}${report.path} ${report.written
      ? 'written'
      : 'is up to date'}`)
  }
}

export async function typegen(options: TypegenOptions): Promise<void> {
  const workspace = await openWorkspace(options)
  const configured = configuredProjects(workspace)
  if (configured.length === 0)
    throw errors.X18N0001({ issue: 'typegen is not enabled in config (set typegen: true or typegen: { output: "..." })' })
  const projects = activeProjects(configured)
  if (projects.length === 0) {
    if (options.json)
      print([], options)
    return
  }
  print(await generate(projects), options)
  if (!options.watch)
    return

  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let pending = false
  const rerun = async (): Promise<void> => {
    if (running) {
      pending = true
      return
    }
    running = true
    try {
      do {
        pending = false
        const reports = await generate(projects).catch((error: unknown) => {
          process.stderr.write(`${error instanceof Error
            ? error.message
            : String(error)}\n`)
          return undefined
        })
        if (reports?.some(report => report.written))
          print(reports, options)
      } while (pending)
    }
    finally {
      running = false
    }
  }
  for (const loaded of projects) {
    loaded.project.watch()
    loaded.project.onChange(() => {
      clearTimeout(timer)
      timer = setTimeout(() => void rerun(), 50)
    })
  }
  out('\nWatching for typegen changes.')
  return new Promise(() => {})
}
