import type { Answers, Diagnostic, EditOp, Fix, KeyInfo, KeyString, LineIndex, LocaleCode, LocaleCoverage, MessageChange, MessageRef, MessageState, Plan, ReviewState, Usage, UsageMatch, WireDiagnostic } from '@x18n/core'
import type { AnalysisView, ApplyView, DiagnosticCount, DiagnosticPage, DiagnosticQuery, ExplainView, HistoryView, KeyDetail, KeyRow, KeyTable, PlanView, ProjectSummary, Snippet, UiProject, UnusedDeletionQuery, UnusedDeletionView, UsageView } from './types'
import { createLineIndex, displayResourceId, errors, placeholderProblems, resourceHosts, toWireDiagnostic } from '@x18n/core'
import { diagnosticPageSize, localeProblemCodes } from './constants'

/** The named project, or the only one. */
export function pickProject(projects: readonly UiProject[], name: string | undefined): UiProject {
  const found = name === undefined
    ? (projects.length === 1
        ? projects[0]
        : undefined)
    : projects.find(p => p.name === name)
  if (!found) {
    throw errors.X18N0003({
      name,
      available: projects.map(p => p.name),
    })
  }
  return found
}

function percent(coverage: LocaleCoverage): number {
  return coverage.total === 0
    ? 100
    : Math.floor((coverage.translated / coverage.total) * 1000) / 10
}

function historyView(change: MessageChange): HistoryView {
  return {
    at: Number.isFinite(change.updatedAt)
      ? change.updatedAt
      : null,
    revision: change.revision,
    author: change.author,
  }
}

/** Locales with an outdated translation, per key. */
function outdatedByKey(coverage: readonly LocaleCoverage[]): Map<KeyString, LocaleCode[]> {
  const out = new Map<KeyString, LocaleCode[]>()
  for (const c of coverage) {
    for (const key of c.outdated) {
      out.set(key, [
        ...out.get(key) ?? [],
        c.locale,
      ])
    }
  }
  return out
}

const recentRevisions = 8
const keysPerRevision = 20

interface GroupedKeys {
  readonly updatedAt: number
  readonly view: HistoryView
  readonly keys: Map<string, { readonly key: KeyString, readonly file: string | undefined, readonly locales: LocaleCode[] }>
}

/** The layers whose messages carry history: the shared one, then the files that own messages. */
function historyLayers(project: UiProject['project']): (string | undefined)[] {
  return [
    undefined,
    ...new Set(project.resources.flatMap(r => r.layer === 'file'
      ? resourceHosts(r)
      : [])),
  ]
}

/** One identity per message: the shared layer first, then each file that owns a message. */
function messageRefs(project: UiProject['project']): MessageRef[] {
  const refs: MessageRef[] = []
  for (const file of historyLayers(project)) {
    const keys = file === undefined
      ? project.keys()
      : project.keys({ file })
    for (const key of keys)
      refs.push({ key, file })
  }
  return refs
}

/** Files one change into its revision group, merging the locales of a key. */
function recordHistory(groups: Map<string, GroupedKeys>, key: KeyString, file: string | undefined, locale: LocaleCode, change: MessageChange): void {
  const id = change.revision ?? 'local'
  const group = groups.get(id) ?? {
    updatedAt: change.updatedAt,
    view: historyView(change),
    keys: new Map(),
  }
  const keyId = file === undefined
    ? key
    : `${file}\u0000${key}`
  const entry = group.keys.get(keyId) ?? {
    key,
    file,
    locales: [],
  }
  entry.locales.push(locale)
  group.keys.set(keyId, entry)
  groups.set(id, group)
}

/** The latest revisions, each with the keys it changed and the locales of a key merged into one entry. */
function recentChangeGroups(project: UiProject['project']): ProjectSummary['changes'] {
  const groups = new Map<string, GroupedKeys>()
  for (const file of historyLayers(project)) {
    for (const key of project.keys({ file })) {
      for (const locale of project.locales) {
        const change = project.history(key, locale, file)
        if (change)
          recordHistory(groups, key, file, locale, change)
      }
    }
  }
  return [
    ...groups.values(),
  ]
    .sort((a, b) => b.updatedAt === a.updatedAt
      ? 0
      : b.updatedAt > a.updatedAt
        ? 1
        : -1)
    .slice(0, recentRevisions)
    .map(({ view, keys }) => ({
      ...view,
      total: keys.size,
      keys: [
        ...keys.values(),
      ]
        .sort((a, b) => a.key.localeCompare(b.key) || (a.file ?? '').localeCompare(b.file ?? ''))
        .slice(0, keysPerRevision)
        .map(({ key, file, locales }) => ({
          key,
          ...file === undefined
            ? {}
            : { file },
          locales,
        })),
    }))
}

function countByCode(diagnostics: readonly Diagnostic[]): DiagnosticCount[] {
  const byCode = new Map<string, DiagnosticCount>()
  for (const d of diagnostics) {
    const entry = byCode.get(d.code)
    byCode.set(d.code, { code: d.code, severity: d.severity, count: (entry?.count ?? 0) + 1 })
  }
  return [
    ...byCode.values(),
  ].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
}

export function summarize({ name, project }: UiProject): ProjectSummary {
  const analysis = project.analyze()
  const messages = messageRefs(project)
  const usages = project.usages()
  const scopedKeys = messages.filter(ref => ref.file !== undefined).length
  const scopedUsages = usages.filter(({ usage }) => usage.layer === 'file').length
  const count = (severities: readonly string[]): number => analysis.diagnostics.filter(d => severities.includes(d.severity)).length
  return {
    name,
    sourceLocale: project.sourceLocale,
    namespaced: project.namespaced,
    locales: analysis.coverage.map((c) => {
      const info = project.localeInfo(c.locale)
      const outdated = new Set(c.outdated)
      const fresh = (keys: readonly KeyString[]): number => keys.filter(key => !outdated.has(key)).length
      return {
        code: c.locale,
        displayName: info.displayName,
        flag: info.flag,
        total: c.total,
        translated: c.translated,
        missing: c.missing.length,
        empty: c.empty.length,
        outdated: c.outdated.length,
        needsReview: fresh(c.needsReview),
        reviewed: fresh(c.reviewed),
        percent: percent(c),
      }
    }),
    resources: project.resources.length,
    keys: messages.length,
    sharedKeys: messages.length - scopedKeys,
    scopedKeys,
    usages: usages.length,
    sharedUsages: usages.length - scopedUsages,
    scopedUsages,
    diagnostics: {
      errors: count(['error']),
      warnings: count(['warning']),
      infos: count(['info', 'hint']),
      byCode: countByCode(analysis.diagnostics),
    },
    presets: project.explain().presets.filter(p => p.reason === 'listed' || p.reason === 'detected').map(p => p.name),
    changes: recentChangeGroups(project),
    reviews: project.reviewFile === undefined
      ? undefined
      : project.reviews({ open: true }).length,
  }
}

export function keyTable({ name, project }: UiProject): KeyTable {
  const analysis = project.analyze()
  // One identity per message: the same spelling in two layers is two rows.
  const idOf = (key: KeyString, file: string | undefined): string => file === undefined
    ? key
    : `${file}\u0000${key}`
  // A key one layer still reads is only unused in the layer that does not.
  const unused = new Set(analysis.unusedMessages.map(ref => idOf(ref.key, ref.file)))
  const diagnostics = new Map<string, number>()
  for (const d of analysis.diagnostics) {
    if (d.key !== undefined) {
      const id = idOf(d.key, d.file)
      diagnostics.set(id, (diagnostics.get(id) ?? 0) + 1)
    }
  }
  const missing = new Map<KeyString, string[]>()
  for (const c of analysis.coverage) {
    for (const key of [
      ...c.missing,
      ...c.empty,
    ]) {
      const list = missing.get(key) ?? []
      missing.set(key, list)
      list.push(c.locale)
    }
  }
  const outdated = outdatedByKey(analysis.coverage)
  const reviews = new Map<string, Record<LocaleCode, ReviewState>>()
  for (const thread of project.reviews({ open: true })) {
    if (thread.state) {
      const id = idOf(thread.key, thread.file)
      reviews.set(id, {
        ...reviews.get(id),
        [thread.locale]: thread.state,
      })
    }
  }
  // Keep paths with only dynamic or undefined usages in the file picker.
  const files = new Map<string, { messages: Set<MessageRef>, dynamic: boolean }>()
  for (const { usage } of project.usages()) {
    let source = files.get(usage.path)
    if (!source) {
      source = {
        messages: new Set(),
        dynamic: false,
      }
      files.set(usage.path, source)
    }
    source.dynamic ||= usage.dynamic !== false
  }
  // Global keys first, then the keys each component owns, so a block message is listed with its file.
  const entries = messageRefs(project)
  const now = Date.now()
  const rows: KeyRow[] = entries.map((entry) => {
    const { key, file } = entry
    const info = project.get(key, file)
    // A call can read a shared message even when its component owns other messages.
    for (const { usage, possible } of info?.usages ?? []) {
      if (!possible)
        files.get(usage.path)!.messages.add(entry)
    }
    // A plain loop: no arrays per key, and no `Math.max(...spread)` on large projects.
    let changedAt: number | undefined
    for (const locale of project.locales) {
      const at = project.history(key, locale, file)?.updatedAt
      if (at !== undefined)
        changedAt = Math.max(changedAt ?? -Infinity, Math.min(at, now))
    }
    const states: Record<LocaleCode, MessageState> = {}
    for (const m of info?.messages ?? []) {
      if (m.state)
        states[m.locale] = m.state
    }
    return {
      key,
      ...file === undefined
        ? {}
        : { file },
      namespace: info?.namespace,
      label: info?.label,
      values: Object.fromEntries((info?.messages ?? []).map(m => [m.locale, m.value])),
      missing: missing.get(key) ?? [],
      unused: unused.has(idOf(key, file)),
      diagnostics: diagnostics.get(idOf(key, file)) ?? 0,
      outdated: outdated.get(key) ?? [],
      changedAt,
      reviews: reviews.get(idOf(key, file)) ?? {},
      states,
    }
  })
  // Keys used in code but defined in no locale still get a row, grouped with the layer that uses them.
  const existing = new Set(rows.map(row => idOf(row.key, row.file)))
  const missingKeys = new Map<string, { key: KeyString, file: string | undefined }>()
  for (const usage of analysis.undefinedUsages) {
    if (usage.key === undefined)
      continue
    const key = project.parseKey(usage.key)
    const file = usage.layer === 'file'
      ? usage.file
      : undefined
    const id = idOf(key, file)
    if (existing.has(id) || missingKeys.has(id))
      continue
    missingKeys.set(id, { key, file })
    files.get(usage.path)?.messages.add({ key, file })
  }
  for (const entry of [
    ...missingKeys.values(),
  ].sort((a, b) => a.key.localeCompare(b.key) || (a.file ?? '').localeCompare(b.file ?? ''))) {
    const id = idOf(entry.key, entry.file)
    rows.push({
      key: entry.key,
      ...entry.file === undefined
        ? {}
        : { file: entry.file },
      missingKey: true,
      namespace: undefined,
      label: undefined,
      values: {},
      missing: [...project.locales],
      unused: false,
      diagnostics: diagnostics.get(id) ?? 0,
      outdated: [],
      changedAt: undefined,
      reviews: reviews.get(id) ?? {},
      states: {},
    })
  }
  return {
    project: name,
    sourceLocale: project.sourceLocale,
    locales: project.locales,
    rows,
    sourceFiles: [...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, source]) => ({
      path,
      messages: [...source.messages],
      dynamic: source.dynamic,
    })),
  }
}

const indexes = new WeakMap<UiProject, Map<string, { text: string, index: LineIndex }>>()

/** Line index of a file, rebuilt only when its text changed. */
function lineIndex(p: UiProject, path: string): LineIndex {
  const text = p.project.text(path) ?? ''
  const cache = indexes.get(p) ?? new Map<string, { text: string, index: LineIndex }>()
  indexes.set(p, cache)
  const cached = cache.get(path)
  if (cached?.text === text)
    return cached.index
  const index = createLineIndex(text)
  cache.set(path, { text, index })
  return index
}

function snippet(index: LineIndex, line: number, around = 2): Snippet {
  const first = Math.max(0, line - around)
  const last = Math.min(index.lineCount - 1, line + around)
  return {
    line: first + 1,
    lines: Array.from({ length: last - first + 1 }, (_, i) => index.line(first + i)),
  }
}

function usageView(p: UiProject, usage: Usage, possible = false, ownerOf?: (usage: Usage) => string | undefined): UsageView {
  const index = lineIndex(p, usage.path)
  const position = index.position(usage.range.start)
  const messageFile = ownerOf?.(usage)
  return {
    key: usage.key,
    ...usage.file === undefined
      ? {}
      : { file: usage.file },
    ...messageFile === undefined
      ? {}
      : { messageFile },
    raw: usage.raw,
    path: usage.path,
    line: position.line + 1,
    column: position.character + 1,
    length: usage.range.end - usage.range.start,
    kind: usage.kind,
    dynamic: usage.dynamic,
    possible,
    snippet: snippet(index, position.line),
  }
}

export function usageViews(p: UiProject, matches: readonly UsageMatch[]): UsageView[] {
  // The host file a call resolves to: its own file's layer when that layer holds the key, else the shared layer.
  const owned = new Map<string, Set<KeyString>>()
  const ownerOf = (usage: Usage): string | undefined => {
    if (usage.file === undefined || usage.key === undefined)
      return undefined
    let keys = owned.get(usage.file)
    if (!keys) {
      keys = new Set(p.project.keys({ file: usage.file }))
      owned.set(usage.file, keys)
    }
    return keys.has(usage.key)
      ? usage.file
      : undefined
  }
  return matches.map(m => usageView(p, m.usage, m.possible, ownerOf))
}

function wire(p: UiProject, diagnostics: readonly Diagnostic[]): WireDiagnostic[] {
  return diagnostics.map(d => toWireDiagnostic(p.name, d, path => p.project.text(path)))
}

function detailOf(p: UiProject, info: KeyInfo, file: string | undefined): KeyDetail {
  const { project } = p
  const syntaxes = project.placeholderSyntaxes
  const outdated = new Set(outdatedByKey(project.analyze().coverage).get(info.key))
  const source = project.message(info.key, project.sourceLocale, file)?.value
  const sourceThen = (change: MessageChange | undefined): string | undefined => {
    const then = change && project.valueAt(info.key, project.sourceLocale, change.updatedAt, file)
    return then === undefined || then === source
      ? undefined
      : String(then)
  }
  // Calls of the same spelling that resolve to another layer: the shared message or another component's block.
  const resolvedFile = (usage: Usage): string | undefined => usage.layer === 'file' && usage.file !== undefined && project.keys({ file: usage.file }).includes(info.key)
    ? usage.file
    : undefined
  const others = new Map<string | undefined, UsageMatch[]>()
  const hasGlobal = project.get(info.key) !== undefined
  for (const match of project.usages({ key: info.key })) {
    const owner = resolvedFile(match.usage)
    if (owner === file)
      continue
    // A call whose key resolves to no message (x18n:missing-key) belongs to no layer's message list.
    if (owner === undefined && !hasGlobal)
      continue
    const list = others.get(owner) ?? []
    list.push(match)
    others.set(owner, list)
  }
  const otherUsages = [
    ...others,
  ]
    .map(([owner, matches]) => ({
      file: owner,
      usages: usageViews(p, matches),
    }))
    .sort((a, b) => (a.file === undefined
      ? -1
      : b.file === undefined
        ? 1
        : a.file.localeCompare(b.file)))
  return {
    project: p.name,
    key: info.key,
    ...file === undefined
      ? {}
      : { file },
    namespace: info.namespace,
    label: info.label,
    messages: info.messages.map((m) => {
      const change = project.history(info.key, m.locale, file)
      const path = project.resources.find(r => r.id === m.resource)?.path ?? displayResourceId(m.resource)
      return {
        locale: m.locale,
        value: m.value,
        path,
        line: lineIndex(p, path).position(m.range?.key.start ?? 0).line + 1,
        placeholders: typeof m.value === 'string'
          ? syntaxes.flatMap(s => s.find(String(m.value))).map(ph => ({ text: ph.text, start: ph.range.start, end: ph.range.end })).sort((a, b) => a.start - b.start)
          : [],
        changed: change && historyView(change),
        outdated: outdated.has(m.locale),
        sourceThen: outdated.has(m.locale)
          ? sourceThen(change)
          : undefined,
        state: m.state,
        description: m.description,
      }
    }),
    missing: info.missing,
    usages: usageViews(p, info.usages),
    otherUsages,
    diagnostics: wire(p, info.diagnostics),
    reviews: info.reviews,
  }
}

function missingKeyDetail(p: UiProject, key: KeyString, file: string | undefined): KeyDetail | null {
  const { project } = p
  const diagnostics = project.analyze().diagnostics.filter(d => d.key === key && (file === undefined
    ? d.file === undefined
    : d.file === file))
  const matches = project.usages({ key })
  const ownerOf = (usage: Usage): string | undefined => usage.layer === 'file'
    ? usage.file
    : undefined
  const own = matches.filter(match => ownerOf(match.usage) === file)
  if (diagnostics.length === 0 && own.length === 0)
    return null
  const others = new Map<string | undefined, UsageMatch[]>()
  for (const match of matches) {
    const owner = ownerOf(match.usage)
    if (owner === file)
      continue
    const list = others.get(owner) ?? []
    list.push(match)
    others.set(owner, list)
  }
  const otherUsages = [
    ...others,
  ]
    .map(([owner, group]) => ({
      file: owner,
      usages: usageViews(p, group),
    }))
    .sort((a, b) => (a.file === undefined
      ? -1
      : b.file === undefined
        ? 1
        : a.file.localeCompare(b.file)))
  return {
    project: p.name,
    key,
    ...file === undefined
      ? {}
      : { file },
    namespace: undefined,
    label: undefined,
    messages: [],
    missing: [
      ...project.locales,
    ],
    usages: usageViews(p, own),
    otherUsages,
    diagnostics: wire(p, diagnostics),
    reviews: project.reviews({
      key,
      ...file === undefined
        ? {}
        : { file },
    }),
  }
}

export function keyDetail(p: UiProject, key: KeyString, file?: string): KeyDetail | null {
  const { project } = p
  const parsed = project.parseKey(key)
  const info = project.get(parsed, file)
  if (info)
    return detailOf(p, info, file)
  if (file !== undefined) {
    const global = project.get(parsed)
    if (global)
      return detailOf(p, global, undefined)
  }
  const missing = missingKeyDetail(p, parsed, file)
  if (missing)
    return missing
  return file === undefined
    ? null
    : missingKeyDetail(p, parsed, undefined)
}

export function analysisView(p: UiProject): AnalysisView {
  const analysis = p.project.analyze()
  const fixesByUsage = new Map<string, Fix[]>()
  for (const d of analysis.diagnostics) {
    if (d.key === undefined || d.location === undefined || d.fixes.length === 0)
      continue
    const id = `${d.location.path}\u0000${d.location.range.start}\u0000${d.key}`
    fixesByUsage.set(id, [
      ...fixesByUsage.get(id) ?? [],
      ...d.fixes,
    ])
  }
  return {
    project: p.name,
    unused: analysis.unused,
    unusedMessages: analysis.unusedMessages,
    undefinedUsages: analysis.undefinedUsages.map((u) => {
      const fixes = u.key === undefined
        ? undefined
        : fixesByUsage.get(`${u.path}\u0000${u.range.start}\u0000${u.key}`)
      return {
        ...usageView(p, u),
        ...fixes === undefined
          ? {}
          : { fixes },
      }
    }),
  }
}

const sortedDiagnostics = new WeakMap<object, Diagnostic[]>()

/** Diagnostics of the project, errors first and otherwise in analysis order; sorted once per analysis. */
function byErrorsFirst(p: UiProject): Diagnostic[] {
  const analysis = p.project.analyze()
  let sorted = sortedDiagnostics.get(analysis)
  if (!sorted) {
    sorted = analysis.diagnostics.toSorted((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
    sortedDiagnostics.set(analysis, sorted)
  }
  return sorted
}

/** One page of the diagnostics that match the query; only that page is converted to the wire shape. */
export function diagnosticPage(p: UiProject, query: DiagnosticQuery): DiagnosticPage {
  const page = query.page ?? 0
  const inLocale = query.locale === undefined
    ? byErrorsFirst(p)
    : byErrorsFirst(p).filter(d => d.locale === query.locale)
  const codes = query.codes && new Set(query.codes)
  const matching = codes
    ? inLocale.filter(d => codes.has(d.code))
    : inLocale
  return {
    project: p.name,
    total: matching.length,
    page,
    pageSize: diagnosticPageSize,
    byCode: countByCode(inLocale),
    items: wire(p, matching.slice(page * diagnosticPageSize, (page + 1) * diagnosticPageSize)),
  }
}

/** Every query the SPA sends for a project, for the static build: all pages of all diagnostics, of each code, and of each locale's problems. */
export function diagnosticQueries(p: UiProject): DiagnosticQuery[] {
  const all = byErrorsFirst(p)
  const out: DiagnosticQuery[] = []
  const add = (filter: Omit<DiagnosticQuery, 'project' | 'page'>, count: number): void => {
    for (let page = 0; page === 0 || page * diagnosticPageSize < count; page++)
      out.push({ project: p.name, ...filter, page })
  }
  add({}, all.length)
  for (const { code, count } of countByCode(all)) {
    add({
      codes: [code],
    }, count)
  }
  for (const locale of p.project.locales)
    add({ codes: localeProblemCodes, locale }, all.filter(d => d.locale === locale && localeProblemCodes.includes(d.code)).length)
  return out
}

export function explainView(p: UiProject): ExplainView {
  const { root: _root, ...rest } = p.project.explain()
  return rest
}

function planView(plan: Plan, problems: PlanView['problems']): PlanView {
  return {
    keys: plan.keys,
    warnings: plan.warnings,
    decisions: plan.decisions,
    changes: plan.changes.map(c => ({ type: c.type, path: c.path })),
    problems,
  }
}

export function previewOps(p: UiProject, ops: readonly EditOp[], answers?: Answers): PlanView {
  return planView(p.project.plan(ops, { answers }), placeholderProblems(p.project, ops))
}

/** Plans and applies ops; placeholder problems block the write unless `force`. */
export async function applyOps(p: UiProject, input: readonly EditOp[], options: { readonly answers?: Answers | undefined, readonly force?: boolean | undefined } = {}): Promise<ApplyView> {
  const author = input.some(op => op.type === 'review' && !op.author)
    ? await p.project.reviewAuthor()
    : undefined
  const ops = author
    ? input.map(op => op.type === 'review' && !op.author
        ? { ...op, author }
        : op)
    : input
  const plan = p.project.plan(ops, { answers: options.answers })
  const problems = placeholderProblems(p.project, ops)
  if (problems.length > 0 && !options.force) {
    return {
      ...planView(plan, problems),
      applied: false,
      revision: p.project.revision,
    }
  }
  const answers: Record<string, string> = Object.fromEntries(plan.decisions.map(d => [d.id, d.default]))
  const result = await p.project.apply(plan, { answers })
  return {
    ...planView({ ...plan, changes: result.changes }, problems),
    applied: true,
    revision: result.revision,
  }
}

/** Plans the bulk delete of unused keys; writes only with `confirm`. */
export async function unusedDeletionView(p: UiProject, query: UnusedDeletionQuery): Promise<UnusedDeletionView> {
  const deletion = p.project.planUnused({ glob: query.glob, namespace: query.namespace })
  const view = {
    ...planView(deletion.plan, []),
    deleted: deletion.keys,
    kept: deletion.kept.map(k => ({
      key: k.key,
      ...k.file === undefined
        ? {}
        : { file: k.file },
      usages: k.usages.map(u => usageView(p, u, true)),
    })),
  }
  if (!query.confirm)
    return { ...view, applied: false, revision: p.project.revision }
  const answers: Record<string, string> = Object.fromEntries(deletion.plan.decisions.map(d => [d.id, query.answers?.[d.id] ?? d.default]))
  const result = await p.project.apply(deletion.plan, { answers })
  return { ...view, applied: true, revision: result.revision }
}
