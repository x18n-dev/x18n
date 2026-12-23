import type { ConfigMigration, LegacyIds } from '@x18n/core'
import type { Workspace } from './load'
import type { MigrationFile } from './migrate'
import { readFile } from 'node:fs/promises'
import { basename, relative } from 'node:path'
import { createLegacyIds, migrateLegacyId } from '@x18n/core'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { configFileNames } from './config'

export interface BuiltinIdsMigrationChange {
  /** Config file, relative to the base directory. */
  readonly file: string
  /** Config path, for example `checks.unused-key` or `formats.json`. */
  readonly path: string
  readonly from: string
  readonly to: string
}

export interface BuiltinIdsMigrationResult {
  /** Rewritable config files with their new content. */
  readonly files: readonly MigrationFile[]
  /** Every id change, including changes that need a manual edit in a TS or JS config. */
  readonly changes: readonly BuiltinIdsMigrationChange[]
  /** What needs attention, for the report. */
  readonly notes: readonly string[]
}

interface MigrateContext {
  readonly file: string
  readonly checks: LegacyIds
  readonly formats: LegacyIds
  readonly translators: LegacyIds
  readonly changes: BuiltinIdsMigrationChange[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(ctx: MigrateContext, path: string, from: string, to: string): void {
  ctx.changes.push({
    file: ctx.file,
    path,
    from,
    to,
  })
}

function migrateChecks(data: Record<string, unknown>, ctx: MigrateContext): boolean {
  const original = new Set(Object.keys(data))
  const next: Record<string, unknown> = {}
  let changed = false
  for (const [id, setting] of Object.entries(data)) {
    const to = migrateLegacyId(id, ctx.checks)
    if (to === undefined) {
      next[id] = setting
      continue
    }
    changed = true
    record(ctx, `checks.${id}`, id, to)
    if (!original.has(to))
      next[to] = setting
  }
  if (changed) {
    for (const key of Object.keys(data))
      delete data[key]
    Object.assign(data, next)
  }
  return changed
}

function migrateFormats(data: Record<string, unknown>, ctx: MigrateContext): boolean {
  let changed = false
  for (const [extension, value] of Object.entries(data)) {
    if (typeof value !== 'string')
      continue
    const to = migrateLegacyId(value, ctx.formats)
    if (to === undefined)
      continue
    changed = true
    record(ctx, `formats.${extension}`, value, to)
    data[extension] = to
  }
  return changed
}

function migrateResources(list: readonly unknown[], ctx: MigrateContext): boolean {
  let changed = false
  list.forEach((item, index) => {
    if (!isRecord(item) || typeof item.format !== 'string')
      return
    const to = migrateLegacyId(item.format, ctx.formats)
    if (to === undefined)
      return
    changed = true
    record(ctx, `resources[${index}].format`, item.format, to)
    item.format = to
  })
  return changed
}

function migrateTranslate(data: Record<string, unknown>, ctx: MigrateContext): boolean {
  let changed = false
  if (Array.isArray(data.translators)) {
    const next = data.translators.map((id, index) => {
      if (typeof id !== 'string')
        return id
      const to = migrateLegacyId(id, ctx.translators)
      if (to === undefined)
        return id
      changed = true
      record(ctx, `translate.translators[${index}]`, id, to)
      return to
    })
    if (changed)
      data.translators = next
  }
  if (isRecord(data.locales)) {
    let localesChanged = false
    const locales: Record<string, unknown> = {}
    for (const [locale, list] of Object.entries(data.locales)) {
      if (!Array.isArray(list)) {
        locales[locale] = list
        continue
      }
      const next = list.map((id, index) => {
        if (typeof id !== 'string')
          return id
        const to = migrateLegacyId(id, ctx.translators)
        if (to === undefined)
          return id
        changed = true
        localesChanged = true
        record(ctx, `translate.locales.${locale}[${index}]`, id, to)
        return to
      })
      locales[locale] = next
    }
    if (localesChanged)
      data.locales = locales
  }
  return changed
}

function migrateConfigObject(data: Record<string, unknown>, ctx: MigrateContext): boolean {
  let changed = false
  if (isRecord(data.checks))
    changed = migrateChecks(data.checks, ctx) || changed
  if (isRecord(data.formats))
    changed = migrateFormats(data.formats, ctx) || changed
  if (Array.isArray(data.resources))
    changed = migrateResources(data.resources, ctx) || changed
  if (isRecord(data.translate))
    changed = migrateTranslate(data.translate, ctx) || changed
  return changed
}

function scalarValue(node: unknown): string | undefined {
  return isScalar(node) && typeof node.value === 'string'
    ? node.value
    : undefined
}

function mapPair(map: unknown, key: string): { key: unknown, value: unknown } | undefined {
  if (!isMap(map))
    return undefined
  return map.items.find(pair => scalarValue(pair.key) === key)
}

function migrateYamlChecks(map: unknown, ctx: MigrateContext): boolean {
  if (!isMap(map))
    return false
  const original = new Set(map.items.map(pair => scalarValue(pair.key)).filter((id): id is string => id !== undefined))
  const remove = new Set<unknown>()
  let changed = false
  for (const pair of map.items) {
    const from = scalarValue(pair.key)
    if (from === undefined)
      continue
    const to = migrateLegacyId(from, ctx.checks)
    if (to === undefined)
      continue
    changed = true
    record(ctx, `checks.${from}`, from, to)
    if (original.has(to)) {
      remove.add(pair)
      continue
    }
    if (isScalar(pair.key))
      pair.key.value = to
  }
  if (remove.size > 0)
    map.items = map.items.filter(pair => !remove.has(pair))
  return changed
}

function migrateYamlFormats(map: unknown, ctx: MigrateContext): boolean {
  if (!isMap(map))
    return false
  let changed = false
  for (const pair of map.items) {
    const extension = scalarValue(pair.key)
    const from = scalarValue(pair.value)
    if (extension === undefined || from === undefined)
      continue
    const to = migrateLegacyId(from, ctx.formats)
    if (to === undefined)
      continue
    changed = true
    record(ctx, `formats.${extension}`, from, to)
    if (isScalar(pair.value))
      pair.value.value = to
  }
  return changed
}

function migrateYamlResources(seq: unknown, ctx: MigrateContext): boolean {
  if (!isSeq(seq))
    return false
  let changed = false
  seq.items.forEach((item, index) => {
    const pair = mapPair(item, 'format')
    const from = scalarValue(pair?.value)
    if (pair === undefined || from === undefined)
      return
    const to = migrateLegacyId(from, ctx.formats)
    if (to === undefined)
      return
    changed = true
    record(ctx, `resources[${index}].format`, from, to)
    if (isScalar(pair.value))
      pair.value.value = to
  })
  return changed
}

function migrateYamlTranslate(map: unknown, ctx: MigrateContext): boolean {
  if (!isMap(map))
    return false
  let changed = false
  const translators = mapPair(map, 'translators')?.value
  if (isSeq(translators)) {
    translators.items.forEach((item, index) => {
      const from = scalarValue(item)
      if (from === undefined)
        return
      const to = migrateLegacyId(from, ctx.translators)
      if (to === undefined)
        return
      changed = true
      record(ctx, `translate.translators[${index}]`, from, to)
      if (isScalar(item))
        item.value = to
    })
  }
  const locales = mapPair(map, 'locales')?.value
  if (isMap(locales)) {
    for (const pair of locales.items) {
      const locale = scalarValue(pair.key)
      if (locale === undefined || !isSeq(pair.value))
        continue
      pair.value.items.forEach((item, index) => {
        const from = scalarValue(item)
        if (from === undefined)
          return
        const to = migrateLegacyId(from, ctx.translators)
        if (to === undefined)
          return
        changed = true
        record(ctx, `translate.locales.${locale}[${index}]`, from, to)
        if (isScalar(item))
          item.value = to
      })
    }
  }
  return changed
}

function migrateYaml(text: string, ctx: MigrateContext): string | undefined {
  const doc = parseDocument(text)
  if (doc.errors.length > 0 || !isMap(doc.contents))
    return undefined
  let changed = false
  changed = migrateYamlChecks(mapPair(doc.contents, 'checks')?.value, ctx) || changed
  changed = migrateYamlFormats(mapPair(doc.contents, 'formats')?.value, ctx) || changed
  changed = migrateYamlResources(mapPair(doc.contents, 'resources')?.value, ctx) || changed
  changed = migrateYamlTranslate(mapPair(doc.contents, 'translate')?.value, ctx) || changed
  return changed
    ? doc.toString()
    : undefined
}

function jsonIndent(text: string): string | number {
  const indent = /^([ \t]+)/m.exec(text)?.[1]
  return indent === undefined
    ? 2
    : indent.startsWith('\t')
      ? '\t'
      : indent.length
}

function migrateJson(text: string, ctx: MigrateContext): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return undefined
  }
  if (!isRecord(parsed) || !migrateConfigObject(parsed, ctx))
    return undefined
  return `${JSON.stringify(parsed, null, jsonIndent(text))}${text.endsWith('\n')
    ? '\n'
    : ''}`
}

function projectsForFile(workspace: Workspace, file: string): readonly Workspace['projects'][number][] {
  return workspace.projects.filter(loaded => file === workspace.configFile || loaded.configFile === file)
}

function legacyMaps(workspace: Workspace, file: string): Pick<MigrateContext, 'checks' | 'formats' | 'translators'> {
  const projects = projectsForFile(workspace, file)
  return {
    checks: createLegacyIds(projects.flatMap(loaded => loaded.project.checkIds)),
    formats: createLegacyIds(projects.flatMap(loaded => loaded.project.formatIds)),
    translators: createLegacyIds(projects.flatMap(loaded => [
      ...loaded.project.translators.keys(),
    ])),
  }
}

function isSuppressedMigration(migration: ConfigMigration, maps: ReturnType<typeof legacyMaps>): boolean {
  if (migration.path.startsWith('checks.'))
    return maps.checks.exact.has(migration.from)
  if (migration.path.startsWith('formats.') || /^resources\[\d+\]\.format$/.test(migration.path))
    return maps.formats.exact.has(migration.from)
  if (migration.path.startsWith('translate.'))
    return maps.translators.exact.has(migration.from)
  return false
}

function migrationBelongsTo(workspace: Workspace, file: string, loaded: Workspace['projects'][number], migration: ConfigMigration): boolean {
  if (migration.origin === 'parent' && file !== workspace.configFile)
    return false
  if (migration.origin === 'user' && loaded.configFile !== file)
    return false
  return true
}

interface MigratedConfigFile {
  readonly file: MigrationFile | undefined
  readonly changes: readonly BuiltinIdsMigrationChange[]
  readonly notes: readonly string[]
}

async function migrateConfigFile(workspace: Workspace, root: string, file: string): Promise<MigratedConfigFile> {
  const path = relative(root, file)
  const maps = legacyMaps(workspace, file)
  const projects = projectsForFile(workspace, file)
  const conflicts = new Set<string>()
  for (const loaded of projects) {
    for (const migration of loaded.project.explain().configMigrations) {
      if (migrationBelongsTo(workspace, file, loaded, migration) && isSuppressedMigration(migration, maps))
        conflicts.add(`${migration.path} (${migration.from})`)
    }
  }
  const notes = conflicts.size > 0
    ? [`${path}: kept ${[...conflicts].join(', ')} because another project defines the exact plugin id.`]
    : []
  const text = await readFile(file, 'utf8')
  const ctx: MigrateContext = {
    file: path,
    ...maps,
    changes: [],
  }
  if (/\.(?:json|ya?ml)$/.test(file)) {
    const content = file.endsWith('.json')
      ? migrateJson(text, ctx)
      : migrateYaml(text, ctx)
    return {
      file: content === undefined
        ? undefined
        : {
            path,
            content,
          },
      changes: content === undefined
        ? []
        : ctx.changes,
      notes,
    }
  }
  const changes: BuiltinIdsMigrationChange[] = []
  const seen = new Set<string>()
  for (const loaded of projects) {
    for (const migration of loaded.project.explain().configMigrations) {
      if (!migrationBelongsTo(workspace, file, loaded, migration) || isSuppressedMigration(migration, maps))
        continue
      const key = `${migration.path}\u0000${migration.from}\u0000${migration.to}`
      if (seen.has(key))
        continue
      seen.add(key)
      changes.push({
        file: path,
        path: migration.path,
        from: migration.from,
        to: migration.to,
      })
    }
  }
  if (changes.length > 0)
    notes.push(`${path} is a TypeScript or JavaScript config; update these ids manually.`)
  return {
    file: undefined,
    changes,
    notes,
  }
}

/** Rewrites JSON and YAML config files; reports changes for TS and JS configs without writing them. */
export async function migrateBuiltinIds(workspace: Workspace, root: string): Promise<BuiltinIdsMigrationResult> {
  const files: MigrationFile[] = []
  const changes: BuiltinIdsMigrationChange[] = []
  const notes: string[] = []
  const configFiles = [
    ...new Set([
      ...workspace.configFile === undefined
        ? []
        : [workspace.configFile],
      ...workspace.projects
        .map(loaded => loaded.configFile)
        .filter((file): file is string => file !== undefined && configFileNames.includes(basename(file))),
    ]),
  ]

  for (const file of configFiles) {
    const migrated = await migrateConfigFile(workspace, root, file)
    if (migrated.file !== undefined)
      files.push(migrated.file)
    changes.push(...migrated.changes)
    notes.push(...migrated.notes)
  }

  return {
    files,
    changes,
    notes,
  }
}
