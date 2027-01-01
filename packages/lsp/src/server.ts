import type { ExtractCandidate } from '@x18n/builtins/extractors'
import type { EditOp, ErrorInfo, FileChange, KeyString, KeyTarget, MessageChange, MessageLeaf, OverlayHost, Plan, Project, ResourceNode, ReviewType, TextRange, TypegenResult, Usage, UsageMatch, Diagnostic as X18nDiagnostic } from '@x18n/core'
import type { NodeHost } from '@x18n/node'
import type {
  CodeAction,
  CodeLens,
  CompletionItem,
  Connection,
  Diagnostic,
  DocumentSymbol,
  Hover,
  InitializeParams,
  InitializeResult,
  InlayHint,
  Location,
  Range,
  SignatureHelp,
  SymbolInformation,
  TextDocumentPositionParams,
  WorkspaceEdit,
} from 'vscode-languageserver'
import type * as P from './protocol'
import type { UiServers } from './ui'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { extractItems, findCandidates } from '@x18n/builtins/extractors'
import { createLineIndex, createOverlayHost, displayResourceId, isX18nError, renderExplanation, renderMessageText, renderPrompt, resourceHosts, toErrorInfo } from '@x18n/core'
import { loadWorkspace, migrateI18nAlly } from '@x18n/node'
import {
  CodeActionKind,
  CompletionItemKind,
  DiagnosticSeverity,
  DidChangeWatchedFilesNotification,
  FileChangeType,
  InsertTextFormat,
  ResponseError,
  SymbolKind,
  TextDocuments,
  TextDocumentSyncKind,
} from 'vscode-languageserver'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { version } from '../package.json' with { type: 'json' }
import { paramText } from './fill'
import { inlineContext, inlineReplacement } from './inline'
import { commands, methods } from './protocol'

export interface ServerProject {
  readonly name: string
  /** Absolute root. */
  readonly root: string
  readonly project: Project
  readonly overlay: OverlayHost
  /** Absolute path of the config file, when there is one. */
  readonly configFile?: string | undefined
}

export interface ServerOptions {
  /** Loads the projects of a workspace folder. Default: `@x18n/node` with an overlay host. */
  readonly loadProjects?: ((folder: string, wrapHost: (host: NodeHost) => OverlayHost) => Promise<readonly Omit<ServerProject, 'overlay'>[]>) | undefined
  /** Starts the UI server for a project (`x18n/openUi`). */
  readonly openUi?: ((project: ServerProject) => Promise<P.OpenUiResult>) | undefined
}

interface Settings {
  annotationMaxLength: number
  displayLocale: string | undefined
  codeLens: boolean
  /** Flag emoji next to locales in hovers. */
  showFlags: boolean
  /** Client commands a hover may link to with `command:` URLs. Empty means no links. */
  hoverCommands: ReadonlySet<string>
}

const reviewTypes: readonly ReviewType[] = [
  'comment',
  'approve',
  'request-change',
  'suggestion',
]

interface ExtractActionData {
  readonly x18n: 'extract'
  readonly uri: string
  readonly items: readonly Pick<ExtractCandidate, 'path' | 'range' | 'original' | 'key' | 'value' | 'replacement' | 'imports'>[]
}

const severities: Record<X18nDiagnostic['severity'], DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
}

function truncate(text: string, max: number): string {
  if (text.length <= max)
    return text
  // A cut between the two halves of an emoji would show a broken character.
  return `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

function findParamsUsage(project: Project, path: string, offset: number): { readonly usage: Usage, readonly range: TextRange } | undefined {
  let found: { readonly usage: Usage, readonly range: TextRange } | undefined
  let span = Number.POSITIVE_INFINITY
  for (const { usage } of project.usages({ path })) {
    const range = usage.paramsRange
    if (!range || offset < range.start || offset > range.end)
      continue
    const size = range.end - range.start
    if (size < span) {
      span = size
      found = { usage, range }
    }
  }
  return found
}

function inTopLevelParamsKey(text: string, range: TextRange, offset: number): boolean {
  if (offset < range.start || offset > range.end)
    return false
  let depth = 0
  let quote: string | undefined
  let inValue = false
  for (let i = range.start; i < offset; i++) {
    const char = text[i]!
    if (quote !== undefined) {
      if (char === '\\')
        i++
      else if (char === quote)
        quote = undefined
      continue
    }
    if (char === '\'' || char === '"' || char === '`') {
      quote = char
    }
    else if (char === '{' || char === '[' || char === '(') {
      depth++
    }
    else if (char === '}' || char === ']' || char === ')') {
      depth--
    }
    else if (depth === 1 && char === ':') {
      inValue = true
    }
    else if (depth === 1 && char === ',') {
      inValue = false
    }
  }
  return depth === 1 && quote === undefined && !inValue
}

function propertyKey(name: string): string {
  return /^[A-Z_$][\w$]*$/i.test(name)
    ? name
    : JSON.stringify(name)
}

function escapeSnippet(text: string): string {
  return text.replace(/[\\$}]/g, '\\$&')
}

function findSignatureUsage(project: Project, path: string, offset: number): { readonly usage: Usage, readonly paramsRange?: TextRange | undefined } | undefined {
  let bestParams: { readonly usage: Usage, readonly paramsRange: TextRange } | undefined
  let bestCall: { readonly usage: Usage } | undefined
  for (const { usage } of project.usages({ path })) {
    const paramsRange = usage.paramsRange
    if (paramsRange && offset >= paramsRange.start && offset <= paramsRange.end) {
      if (!bestParams || (paramsRange.end - paramsRange.start) < (bestParams.paramsRange.end - bestParams.paramsRange.start))
        bestParams = { usage, paramsRange }
      continue
    }
    const callRange = usage.callRange ?? usage.expression
    if (!callRange || offset < callRange.start || offset > callRange.end)
      continue
    if (!bestCall || (callRange.end - callRange.start) < ((bestCall.usage.callRange ?? bestCall.usage.expression)!.end - (bestCall.usage.callRange ?? bestCall.usage.expression)!.start))
      bestCall = { usage }
  }
  return bestParams ?? bestCall
}

function callCallee(text: string, usage: Usage): string | undefined {
  const call = usage.callRange ?? usage.expression
  if (call) {
    let depth = 0
    let quote: string | undefined
    let open = -1
    for (let i = call.start; i < call.end; i++) {
      const char = text[i]!
      if (quote !== undefined) {
        if (char === '\\')
          i++
        else if (char === quote)
          quote = undefined
        continue
      }
      if (char === '\'' || char === '"' || char === '`') {
        quote = char
      }
      else if (char === '(') {
        if (depth === 0)
          open = i
        depth++
      }
      else if (char === ')') {
        depth = Math.max(0, depth - 1)
      }
    }
    return open > call.start
      ? text.slice(call.start, open).trim()
      : undefined
  }
  const before = text.slice(Math.max(0, usage.range.start - 200), usage.range.start)
  return /<([A-Z][\w.-]*)\b[^<>]*$/i.exec(before)?.[1]
}

function activeParamIndex(text: string, range: TextRange, offset: number, params: readonly { readonly name: string }[]): number | undefined {
  if (params.length === 0)
    return undefined
  const inside = text.slice(range.start + 1, offset)
  const segments: string[] = []
  let current = ''
  let depth = 0
  let quote: string | undefined
  for (let i = 0; i < inside.length; i++) {
    const char = inside[i]!
    if (quote !== undefined) {
      current += char
      if (char === '\\' && i + 1 < inside.length)
        current += inside[++i]
      else if (char === quote)
        quote = undefined
      continue
    }
    if (char === '\'' || char === '"' || char === '`') {
      quote = char
      current += char
    }
    else if (char === '{' || char === '[' || char === '(') {
      depth++
      current += char
    }
    else if (char === '}' || char === ']' || char === ')') {
      depth--
      current += char
    }
    else if (char === ',' && depth === 0) {
      segments.push(current)
      current = ''
    }
    else {
      current += char
    }
  }
  segments.push(current)
  const segment = segments.at(-1) ?? ''
  const match = /^\s*(?:['"]([^'"]+)['"]|([A-Z_$][\w$]*))/i.exec(segment)
  const name = match?.[1] ?? match?.[2]
  if (name !== undefined) {
    const found = params.findIndex(param => param.name === name)
    if (found >= 0)
      return found
  }
  const index = segments.length - 1
  return index < params.length
    ? index
    : params.length - 1
}

function signatureResult(label: string, parameters: { label: string }[], active: number | undefined): SignatureHelp {
  return {
    signatures: [
      {
        label,
        parameters,
        ...active === undefined
          ? {}
          : { activeParameter: active },
      },
    ],
    activeSignature: 0,
    ...active === undefined
      ? {}
      : { activeParameter: active },
  }
}

function messageSignatureHelp(usage: Usage, text: string, paramsRange: TextRange | undefined, messageParams: readonly { readonly name: string, readonly type: string }[], offset: number): SignatureHelp {
  const parameters = messageParams.map(param => ({
    label: `${propertyKey(param.name)}: ${param.type}`,
  }))
  const list = parameters.map(param => param.label).join(', ')
  const key = JSON.stringify(usage.raw || usage.key)
  const callee = callCallee(text, usage)
  const label = callee !== undefined
    ? `${callee}(${key}${messageParams.length > 0
      ? `, { ${list} }`
      : ''})`
    : messageParams.length > 0
      ? `${key}: { ${list} }`
      : key
  const active = paramsRange === undefined
    ? undefined
    : activeParamIndex(text, paramsRange, offset, messageParams)
  return signatureResult(label, parameters, active)
}

function genericSignatureHelp(usage: Usage, text: string, knownKey: boolean, offset: number): SignatureHelp {
  const callee = callCallee(text, usage)
  const keyLabel = knownKey
    ? JSON.stringify(usage.raw || usage.key)
    : 'key: string'
  const hasOtherArgs = (usage.callArgs?.length ?? 0) > 1
  const restLabel = hasOtherArgs ? '...args: unknown[]' : undefined
  const label = callee !== undefined
    ? `${callee}(${keyLabel}${restLabel === undefined
      ? ''
      : `, ${restLabel}`})`
    : restLabel === undefined
      ? keyLabel
      : `${keyLabel}, ${restLabel}`
  const parameters = [
    { label: keyLabel },
  ]
  if (restLabel !== undefined)
    parameters.push({ label: restLabel })
  const args = usage.callArgs ?? []
  const index = args.findIndex(range => offset >= range.start && offset <= range.end)
  const active = args.length === 0
    ? undefined
    : index > 0 && restLabel !== undefined
      ? 1
      : 0
  return signatureResult(label, parameters, active)
}

function display(value: unknown): string | undefined {
  return value === undefined
    ? undefined
    : typeof value === 'string'
      ? value
      : JSON.stringify(value)
}

/**
 * The text a message value shows in an annotation: its literals decoded, and the params the call
 * passes filled in. Undefined only for a missing value.
 */
function valueText(project: Project, value: MessageLeaf | undefined, params: Readonly<Record<string, string>> | undefined): string | undefined {
  const raw = display(value)
  return raw === undefined
    ? undefined
    : renderMessageText({
        value: raw,
        syntax: project.messageSyntax,
        placeholders: project.placeholderSyntaxes,
        placeholder: paramText(params, project.placeholderSyntaxes),
      })
}

/** One locale's value as it appears in completion documentation. */
function localeValueText(project: Project, value: string | undefined): string {
  return value === undefined
    ? '_missing_'
    : value === ''
      ? '_empty_'
      : renderMessageText({
          value,
          syntax: project.messageSyntax,
          placeholders: project.placeholderSyntaxes,
        }).replace(/\r?\n/g, ' ')
}

/** The innermost call expression containing `offset`, when the scanner knows it. */
function innermostUsage(usages: readonly UsageMatch[], offset: number): Usage | undefined {
  let best: Usage | undefined
  for (const { usage } of usages) {
    const expression = usage.expression
    if (expression === undefined || offset < expression.start || offset > expression.end)
      continue
    if (!best || (expression.end - expression.start) < (best.expression!.end - best.expression!.start))
      best = usage
  }
  return best
}

/** A single key on the line ending at `offset`, from usages or resource keys. */
function lineEndKey(
  usages: readonly UsageMatch[],
  nodes: readonly ResourceNode[],
  lineStart: number,
  offset: number,
): KeyTarget | undefined {
  let bestUsage: Usage | undefined
  let usageCount = 0
  for (const { usage } of usages) {
    if (usage.key === undefined || usage.range.start < lineStart || usage.range.end > offset)
      continue
    usageCount++
    bestUsage = usage
  }
  if (usageCount > 1)
    return undefined
  if (bestUsage && bestUsage.key !== undefined) {
    return {
      type: 'key',
      key: bestUsage.key,
      range: bestUsage.range,
      source: 'usage',
      usage: bestUsage,
    }
  }
  let bestNode: ResourceNode | undefined
  let nodeCount = 0
  for (const node of nodes) {
    if (!node.leaf || node.range.key.start < lineStart || node.range.key.end > offset)
      continue
    nodeCount++
    bestNode = node
  }
  if (nodeCount === 1 && bestNode) {
    return {
      type: 'key',
      key: bestNode.key,
      range: bestNode.range.key,
      source: 'resource',
    }
  }
  return undefined
}

const timeUnits = [
  ['year', 31_536e6],
  ['month', 2_592e6],
  ['week', 6_048e5],
  ['day', 864e5],
  ['hour', 36e5],
  ['minute', 6e4],
] as const

function changedAt(change: MessageChange): string {
  if (!Number.isFinite(change.updatedAt))
    return 'changed locally'
  const diff = change.updatedAt - Date.now()
  const [unit, size] = timeUnits.find(([, size]) => Math.abs(diff) >= size) ?? ['minute', 6e4]
  const when = new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(Math.round(diff / size), unit)
  return [
    when,
    change.revision?.slice(0, 7),
    change.author,
  ].filter(Boolean).join(' · ')
}

function posix(path: string): string {
  return sep === '\\'
    ? path.replace(/\\/g, '/')
    : path
}

/** The file-layer host to query for a key in this document: the document itself when it hosts the key, else a host of the resource. */
function layerOwnerOf(project: Project, path: string, key: string): string | undefined {
  const fileResources = project.resources.filter(resource => resource.layer === 'file')
  const ordered = [
    ...fileResources.filter(resource => resource.path === path),
    ...fileResources.filter(resource => resource.path !== path && resourceHosts(resource).includes(path)),
  ]
  for (const resource of ordered) {
    const hosts = resourceHosts(resource)
    if (hosts.includes(path) && project.keys({ file: path }).includes(key))
      return path
    const owner = hosts.find(file => project.keys({ file }).includes(key))
    if (owner !== undefined)
      return owner
  }
  return undefined
}

/** The file that owns the message a key target names, when it belongs to the file layer. */
interface TreeEntry {
  readonly key: KeyString
  readonly missing: boolean
  readonly file: string | undefined
}

/** Defined global keys, then keys used in code that no locale defines. */
function treeEntries(project: Project): TreeEntry[] {
  const defined = project.keys()
  const definedSet = new Set(defined)
  const missing = new Map<KeyString, string | undefined>()
  for (const usage of project.analyze().undefinedUsages) {
    if (usage.key === undefined || definedSet.has(usage.key) || missing.has(usage.key))
      continue
    missing.set(usage.key, usage.layer === 'file'
      ? usage.file
      : undefined)
  }
  return [
    ...defined.map(key => ({ key, missing: false, file: undefined })),
    ...[...missing].map(([key, file]) => ({ key, missing: true, file })),
  ]
}

function treeChildOf(key: KeyString, parent: string | undefined, project: Project, separator: string | false, joiner: string): string | undefined {
  const namespaceNode = (node: string): boolean => project.namespaced && node.endsWith(':')
  if (parent !== undefined && !namespaceNode(parent) && separator === false)
    return undefined
  if (parent !== undefined && !key.startsWith(namespaceNode(parent)
    ? parent
    : `${parent}${joiner}`)) {
    return undefined
  }
  const rest = parent === undefined
    ? key
    : key.slice(parent.length + (namespaceNode(parent)
        ? 0
        : joiner.length))
  const ns = parent === undefined && project.namespaced
    ? rest.slice(0, rest.indexOf(':') + 1)
    : ''
  const segment = ns || (separator === false
    ? rest
    : rest.split(separator)[0]!)
  return parent === undefined
    ? segment
    : `${parent}${namespaceNode(parent)
      ? ''
      : joiner}${segment}`
}

function ownedFile(project: Project, path: string, target: KeyTarget): string | undefined {
  if (target.type !== 'key')
    return undefined
  if (target.usage?.file !== undefined) {
    // A call of a component with a block reads its own layer only when that layer holds the key.
    return project.keys({ file: target.usage.file }).includes(target.key)
      ? target.usage.file
      : undefined
  }
  if (target.source !== 'resource')
    return undefined
  // A block message sits in the resource under the cursor, and `file` is a component that hosts it.
  return layerOwnerOf(project, path, target.key)
}

/** Hover links to client commands. A client lists the ones it runs in `hoverCommands`; others get no links. */
const hoverLinks: readonly { readonly command: string, readonly title: string }[] = [
  { command: 'x18n.openKey', title: 'Open in UI' },
  { command: 'x18n.copyTranslatePrompt', title: 'Copy translate prompt' },
  { command: 'x18n.translateWithAgent', title: 'Translate with agent' },
]

/** Most clients open a `command:` link as a URL and fail, so links appear only for commands the client opted into. */
function hoverSuffix(enabled: ReadonlySet<string>, usages: number, total: number, args: string): string {
  // The key's total first, then how many of those calls resolve to the message this hover shows.
  const count = total > usages
    ? `${total} usage${total === 1
      ? ''
      : 's'} (${usages} in this layer)`
    : `${usages} usage${usages === 1
      ? ''
      : 's'}`
  const links = hoverLinks
    .filter(link => enabled.has(link.command))
    .map(link => `[${link.title}](command:${link.command}?${args})`)
  return [count, ...links].join(' · ')
}

class Server {
  readonly documents = new TextDocuments(TextDocument)
  readonly projects: ServerProject[] = []
  /** Workspace folders whose projects could not be loaded. */
  readonly failures: { readonly folder: string, readonly error: ErrorInfo }[] = []
  readonly published = new Map<string, Set<string>>()
  readonly publishedKeys = new Map<string, Map<string, string>>()
  readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly typegenTimers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly sourceResourcePaths = new Map<string, ReadonlySet<string>>()
  watchedTimer: ReturnType<typeof setTimeout> | undefined
  pendingWatched: { uri: string, type: number }[] = []
  /** Rescans not started yet, and those running, by document. */
  readonly scheduled = new Map<string, () => Promise<void>>()
  readonly running = new Map<string, Promise<void>>()
  readonly settings: Settings = {
    annotationMaxLength: 40,
    displayLocale: undefined,
    codeLens: false,
    showFlags: true,
    hoverCommands: new Set(),
  }

  ready: Promise<void> = Promise.resolve()
  private readyResolve: (() => void) | undefined
  folders: string[] = []
  watchRegistration = false
  /** True when the client can resolve a code action `edit`. Otherwise extract actions carry the edit immediately. */
  resolveExtractEdit = false

  constructor(readonly connection: Connection, readonly options: ServerOptions) {}

  /** ---- Paths and positions ---- */
  locate(uri: string): { entry: ServerProject, path: string } | undefined {
    if (!uri.startsWith('file:'))
      return undefined
    const file = fileURLToPath(uri)
    let best: ServerProject | undefined
    for (const entry of this.projects) {
      const rel = relative(entry.root, file)
      if (!rel.startsWith('..') && !resolve(entry.root, rel).startsWith('..') && (!best || entry.root.length > best.root.length))
        best = entry
    }
    return best
      ? {
          entry: best,
          path: posix(relative(best.root, file)),
        }
      : undefined
  }

  uriOf(entry: ServerProject, path: string): string {
    return pathToFileURL(resolve(entry.root, path)).href
  }

  text(entry: ServerProject, path: string): string {
    return this.documents.get(this.uriOf(entry, path))?.getText() ?? entry.project.text(path) ?? ''
  }

  range(entry: ServerProject, path: string, range: TextRange): Range {
    const index = createLineIndex(this.text(entry, path))
    return {
      start: index.position(range.start),
      end: index.position(range.end),
    }
  }

  offset(uri: string, position: P.Position, entry: ServerProject, path: string): number {
    const document = this.documents.get(uri)
    return document
      ? document.offsetAt(position)
      : createLineIndex(this.text(entry, path)).offset(position)
  }

  location(entry: ServerProject, path: string, range: TextRange): Location {
    return {
      uri: this.uriOf(entry, path),
      range: this.range(entry, path, range),
    }
  }

  at(params: TextDocumentPositionParams): { entry: ServerProject, path: string, offset: number } | undefined {
    const found = this.locate(params.textDocument.uri)
    if (!found)
      return undefined
    return {
      ...found,
      offset: this.offset(params.textDocument.uri, params.position, found.entry, found.path),
    }
  }

  displayLocale(entry: ServerProject): string {
    const wanted = this.settings.displayLocale
    return wanted && entry.project.locales.includes(wanted)
      ? wanted
      : entry.project.sourceLocale
  }

  resourcePath(entry: ServerProject, id: string): string {
    return entry.project.resources.find(r => r.id === id)?.path ?? displayResourceId(id)
  }

  /** ---- Lifecycle ---- */
  async load(): Promise<void> {
    for (const folder of this.folders) {
      const overlays: OverlayHost[] = []
      const wrap = (host: NodeHost): OverlayHost => {
        const overlay = createOverlayHost(host)
        overlays.push(overlay)
        return overlay
      }
      const loaded = await (this.options.loadProjects
        ? this.options.loadProjects(folder, wrap)
        : loadWorkspace({ cwd: folder, wrapHost: wrap }).then(workspace => workspace.projects)).catch((error: unknown) => {
        const info = toErrorInfo(error)
        this.failures.push({ folder, error: info })
        void this.connection.window.showWarningMessage(`x18n: ${info.why}`)
        return []
      })
      loaded.forEach((item, i) => {
        const overlay = overlays[i]
        if (overlay && !this.projects.some(p => p.root === item.root)) {
          this.projects.push({
            name: item.name,
            root: item.root,
            project: item.project,
            overlay,
            configFile: item.configFile,
          })
        }
      })
    }
    // Editors show the server log, so a workspace without locale files explains itself as `x18n doctor` would.
    if (this.projects.every(entry => entry.project.resources.length === 0))
      this.connection.console.info(`No locale files found in the workspace.\n\n${this.explain()}`)
    for (const entry of this.projects) {
      this.rememberSourceResources(entry)
      entry.project.onChange((change) => {
        if (this.sourceResourceChanged(entry, change.paths))
          this.scheduleTypegen(entry)
        void this.connection.sendNotification(methods.changed, { project: entry.name, revision: change.revision, keys: change.keys } satisfies P.ChangedParams)
        this.publishDiagnostics()
      })
      void entry.project.loadHistory({ watch: true })
    }
  }

  async initialize(params: InitializeParams): Promise<InitializeResult> {
    const folders = params.workspaceFolders?.map(folder => fileURLToPath(folder.uri)) ?? []
    if (folders.length === 0 && params.rootUri)
      folders.push(fileURLToPath(params.rootUri))
    this.folders = folders
    this.watchRegistration = params.capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration === true
    this.resolveExtractEdit = params.capabilities.textDocument?.codeAction?.resolveSupport?.properties.includes('edit') === true
    const options = params.initializationOptions as Record<string, unknown> | undefined // free-form client data; read field by field
    // `loadFolders` names the folders to load. Absent loads every folder. An empty list loads none.
    // A path that is not a workspace folder is dropped, so the option cannot widen the workspace.
    const loadFolders = options?.loadFolders
    if (Array.isArray(loadFolders)) {
      const wanted = new Set<string>()
      for (const entry of loadFolders) {
        if (typeof entry === 'string')
          wanted.add(resolve(entry))
      }
      this.folders = this.folders.filter(folder => wanted.has(resolve(folder)))
    }
    const settings = options as Partial<Record<keyof Settings, unknown>> | undefined
    if (typeof settings?.displayLocale === 'string')
      this.settings.displayLocale = settings.displayLocale
    if (typeof settings?.annotationMaxLength === 'number')
      this.settings.annotationMaxLength = settings.annotationMaxLength
    if (typeof settings?.codeLens === 'boolean')
      this.settings.codeLens = settings.codeLens
    if (typeof settings?.showFlags === 'boolean')
      this.settings.showFlags = settings.showFlags
    if (Array.isArray(settings?.hoverCommands))
      this.settings.hoverCommands = new Set(settings.hoverCommands.filter(command => typeof command === 'string'))
    this.ready = new Promise<void>((resolve) => {
      this.readyResolve = resolve
    })
    return {
      serverInfo: { name: 'x18n', version },
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        definitionProvider: true,
        implementationProvider: true,
        referencesProvider: true,
        renameProvider: { prepareProvider: true },
        hoverProvider: true,
        inlayHintProvider: true,
        completionProvider: {
          triggerCharacters: ['.', '\'', '"', '`', ':', '{', ','],
          resolveProvider: true,
        },
        signatureHelpProvider: {
          triggerCharacters: ['(', '\'', '"', '`', ',', '{'],
          retriggerCharacters: [',', ':'],
        },
        codeActionProvider: {
          codeActionKinds: [CodeActionKind.QuickFix, CodeActionKind.RefactorExtract, CodeActionKind.RefactorInline],
          resolveProvider: true,
        },
        documentSymbolProvider: true,
        workspaceSymbolProvider: true,
        codeLensProvider: { resolveProvider: false },
        executeCommandProvider: {
          commands: Object.values(commands),
        },
      },
    }
  }

  async initialized(): Promise<void> {
    const done = this.readyResolve
    this.readyResolve = undefined
    const run = (async () => {
      const progress = await this.connection.window.createWorkDoneProgress().catch(() => undefined)
      progress?.begin('x18n', 0, 'Indexing keys and usages', false)
      try {
        await this.load()
      }
      finally {
        progress?.done()
        done?.()
      }
    })()
    if (!done)
      this.ready = run
    await run
    this.publishDiagnostics()
    if (this.watchRegistration) {
      void this.connection.client.register(DidChangeWatchedFilesNotification.type, {
        watchers: [
          { globPattern: '**/*' },
        ],
      }).catch(() => undefined)
    }
  }

  sourceResourcePathsOf(entry: ServerProject): Set<string> {
    return new Set(entry.project.resources
      .filter(resource => resource.layer === 'global' && resource.locale === entry.project.sourceLocale)
      .map(resource => resource.path))
  }

  rememberSourceResources(entry: ServerProject): ReadonlySet<string> {
    const paths = this.sourceResourcePathsOf(entry)
    this.sourceResourcePaths.set(entry.root, paths)
    return paths
  }

  sourceResourceChanged(entry: ServerProject, paths: readonly string[]): boolean {
    if (!entry.project.config.typegen.enabled)
      return false
    const previous = this.sourceResourcePaths.get(entry.root) ?? new Set<string>()
    const current = this.rememberSourceResources(entry)
    return paths.some(path => previous.has(path) || current.has(path))
  }

  scheduleTypegen(entry: ServerProject): void {
    clearTimeout(this.typegenTimers.get(entry.root))
    this.typegenTimers.set(entry.root, setTimeout(() => {
      this.typegenTimers.delete(entry.root)
      void entry.project.writeTypegen()
        .then((result) => {
          if (result)
            this.publishDiagnostics()
        })
        .catch((error: unknown) => {
          void this.connection.window.showWarningMessage(`x18n typegen: ${error instanceof Error
            ? error.message
            : String(error)}`)
        })
    }, 150))
  }

  /** ---- Document sync ---- */
  schedule(uri: string, run: () => Promise<void>): void {
    clearTimeout(this.timers.get(uri))
    this.scheduled.set(uri, run)
    this.timers.set(uri, setTimeout(() => void this.flush(uri), 100))
  }

  /** Runs a scheduled rescan now and waits for it, for answers whose positions must match the text of the document. */
  async flush(uri: string): Promise<void> {
    const run = this.scheduled.get(uri)
    if (run) {
      clearTimeout(this.timers.get(uri))
      this.timers.delete(uri)
      this.scheduled.delete(uri)
      const running = run().finally(() => {
        if (this.running.get(uri) === running)
          this.running.delete(uri)
      })
      this.running.set(uri, running)
    }
    await this.running.get(uri)
  }

  async changed(uri: string, text: string | undefined): Promise<void> {
    await this.ready
    const found = this.locate(uri)
    if (!found) {
      return
    }
    if (text === undefined) {
      found.entry.overlay.clearOverlay(found.path)
    }
    else {
      const unchanged = found.entry.project.text(found.path) === text
      found.entry.overlay.setOverlay(found.path, text)
      if (unchanged) {
        return
      }
    }
    await found.entry.project.update([
      { type: 'change', path: found.path },
    ])
  }

  queueWatched(changes: readonly { uri: string, type: number }[]): void {
    this.pendingWatched.push(...changes)
    clearTimeout(this.watchedTimer)
    this.watchedTimer = setTimeout(() => {
      const pending = this.pendingWatched
      this.pendingWatched = []
      void this.watched(pending)
    }, 50)
  }

  watchedRelevant(entry: ServerProject, path: string): boolean {
    if (entry.project.owns(path))
      return true
    const base = path.slice(path.lastIndexOf('/') + 1)
    if (base === 'package.json' || base === '.gitignore' || base.startsWith('x18n.config.'))
      return true
    const slash = path.lastIndexOf('/')
    const dot = path.lastIndexOf('.')
    if (dot <= slash)
      return false
    const ext = path.slice(dot + 1).toLowerCase()
    const explained = entry.project.explain()
    if (explained.formats.some(format => format.extensions.includes(ext)))
      return true
    if (explained.scanners.some(scanner => scanner.extensions.includes(ext)))
      return true
    if (Object.keys(entry.project.config.formats).some(key => key.replace(/^\./, '').toLowerCase() === ext))
      return true
    if (entry.project.config.usage.regex.some(spec => spec.extensions.includes(ext)))
      return true
    if (entry.project.resources.some(resource => resource.path.toLowerCase().endsWith(`.${ext}`)))
      return true
    return /^(?:[cm]?[jt]sx?|vue|svelte|astro|html|jsonc?|ya?ml|mdx?)$/i.test(ext)
  }

  async watched(changes: readonly { uri: string, type: number }[]): Promise<void> {
    await this.ready
    const byProject = new Map<ServerProject, { type: 'create' | 'change' | 'delete', path: string }[]>()
    for (const change of changes) {
      const found = this.locate(change.uri)
      if (!found || found.path.startsWith('node_modules/') || found.path.includes('/node_modules/') || this.documents.get(change.uri))
        continue
      if (!this.watchedRelevant(found.entry, found.path))
        continue
      if (change.type !== FileChangeType.Changed || found.path === '.gitignore' || found.path.endsWith('/.gitignore'))
        found.entry.overlay.invalidateTree?.()
      const list = byProject.get(found.entry) ?? []
      byProject.set(found.entry, list)
      list.push({
        type: change.type === FileChangeType.Created
          ? 'create'
          : change.type === FileChangeType.Deleted
            ? 'delete'
            : 'change',
        path: found.path,
      })
    }
    for (const [entry, events] of byProject)
      await entry.project.update(events)
  }

  diagnosticFingerprint(diagnostics: readonly Diagnostic[]): string {
    return JSON.stringify(diagnostics.map(diagnostic => [
      diagnostic.range.start.line,
      diagnostic.range.start.character,
      diagnostic.range.end.line,
      diagnostic.range.end.character,
      diagnostic.severity,
      diagnostic.code,
      diagnostic.source,
      diagnostic.message,
      diagnostic.tags,
      diagnostic.relatedInformation,
      diagnostic.data,
    ]))
  }

  publishDiagnostics(): void {
    for (const entry of this.projects) {
      const byFile = new Map<string, Diagnostic[]>()
      for (const d of entry.project.analyze().diagnostics) {
        if (!d.location)
          continue
        const uri = this.uriOf(entry, d.location.path)
        const list = byFile.get(uri) ?? []
        byFile.set(uri, list)
        list.push({
          range: this.range(entry, d.location.path, d.location.range),
          severity: severities[d.severity],
          code: d.code,
          source: 'x18n',
          message: d.message,
          data: { key: d.key, locale: d.locale },
        })
      }
      const previous = this.published.get(entry.root) ?? new Set()
      const previousKeys = this.publishedKeys.get(entry.root) ?? new Map()
      const nextKeys = new Map<string, string>()
      for (const uri of previous) {
        if (!byFile.has(uri))
          void this.connection.sendDiagnostics({ uri, diagnostics: [] })
      }
      for (const [uri, diagnostics] of byFile) {
        const fingerprint = this.diagnosticFingerprint(diagnostics)
        nextKeys.set(uri, fingerprint)
        if (previousKeys.get(uri) !== fingerprint)
          void this.connection.sendDiagnostics({ uri, diagnostics })
      }
      this.published.set(entry.root, new Set(byFile.keys()))
      this.publishedKeys.set(entry.root, nextKeys)
    }
  }

  /** ---- Symbols ---- */
  entryLocation(entry: ServerProject, node: ResourceNode): Location {
    return this.location(entry, node.path, node.range.key)
  }

  async definition(params: TextDocumentPositionParams): Promise<Location[] | null> {
    await this.ready
    const at = this.at(params)
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    const nodes = at.entry.project.locations(target.key)
    const source = nodes.find(node => node.locale === at.entry.project.sourceLocale) ?? nodes[0]
    return source
      ? [
          this.entryLocation(at.entry, source),
        ]
      : null
  }

  async implementation(params: TextDocumentPositionParams): Promise<Location[] | null> {
    await this.ready
    const at = this.at(params)
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    return at.entry.project.locations(target.key).map(node => this.entryLocation(at.entry, node))
  }

  async references(params: TextDocumentPositionParams & { context: { includeDeclaration: boolean } }): Promise<Location[] | null> {
    await this.ready
    const at = this.at(params)
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    const { project } = at.entry
    const matches = target.type === 'subtree'
      ? project.usages({ prefix: target.key })
      : project.usages({ key: target.key })
    // Locale entries are implementations, not references: siblings stay out of this list.
    return matches.map(m => this.location(at.entry, m.usage.path, m.usage.range))
  }

  async prepareRename(params: TextDocumentPositionParams): Promise<{ range: Range, placeholder: string } | null> {
    await this.ready
    const at = this.at(params)
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    return {
      range: this.range(at.entry, at.path, target.range),
      placeholder: target.key,
    }
  }

  async rename(params: TextDocumentPositionParams & { newName: string }): Promise<WorkspaceEdit | null> {
    await this.ready
    const at = this.at(params)
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    const { project } = at.entry
    const to = project.parseKey(params.newName.trim())
    const op: EditOp = target.type === 'subtree'
      ? { type: 'rename-prefix', from: target.key, to }
      : { type: 'rename', from: target.key, to }
    const plan = this.plan(project, [op])
    if (plan.warnings.length)
      void this.connection.window.showWarningMessage(`x18n: ${plan.warnings.join(' ')}`)
    return this.workspaceEdit(at.entry, plan, project.typegenAfter([op]))
  }

  plan(project: Project, ops: readonly EditOp[]): Plan {
    try {
      return project.plan(ops)
    }
    catch (error) {
      if (isX18nError(error) && error.code === 'X18N4002')
        throw new ResponseError(1, `[${error.code}] ${error.message}. ${error.fix}`, toErrorInfo(error))
      throw new ResponseError(1, isX18nError(error)
        ? `${error.message}. ${error.fix}`
        : String(error))
    }
  }

  workspaceEdit(entry: ServerProject, plan: Plan, typegen?: TypegenResult | undefined): WorkspaceEdit {
    const documentChanges: NonNullable<WorkspaceEdit['documentChanges']>[number][] = []
    const toEdit = (change: FileChange): void => {
      const uri = this.uriOf(entry, change.path)
      if (change.type === 'create') {
        documentChanges.push({
          kind: 'create',
          uri,
          options: { ignoreIfExists: true },
        })
        documentChanges.push({
          textDocument: { uri, version: null },
          edits: [
            {
              range: {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 0 },
              },
              newText: change.content,
            },
          ],
        })
      }
      else if (change.type === 'delete') {
        documentChanges.push({ kind: 'delete', uri })
      }
      else {
        documentChanges.push({
          textDocument: { uri, version: this.documents.get(uri)?.version ?? null },
          edits: change.edits.map(edit => ({
            range: this.range(entry, change.path, edit.range),
            newText: edit.text,
          })),
        })
      }
    }
    plan.changes.forEach(toEdit)
    if (typegen && typegen.content !== typegen.current) {
      toEdit(typegen.current === undefined
        ? { type: 'create', path: typegen.path, content: typegen.content }
        : {
            type: 'edit',
            path: typegen.path,
            edits: [
              {
                range: { start: 0, end: typegen.current.length },
                text: typegen.content,
              },
            ],
          })
    }
    return { documentChanges }
  }

  /** ---- Editor features ---- */
  /**
   * The key under a position for `x18n/keyInfo`. `keyAt` covers the key
   * literal; the whole call belongs to the same key too, and the innermost
   * call wins so a nested key never resolves to its parent's key. A position
   * on the last character or at the end of the line covers the end-of-line
   * annotation the editor draws, when the line holds exactly one key.
   */
  keyInfoTarget(entry: ServerProject, path: string, offset: number): KeyTarget | undefined {
    const exact = entry.project.keyAt(path, offset)
    if (exact !== undefined)
      return exact
    const usages = entry.project.usages({ path })
    const innermost = innermostUsage(usages, offset)
    if (innermost) {
      const key = innermost.key
      if (key === undefined)
        return undefined
      return {
        type: 'key',
        key,
        range: innermost.range,
        source: 'usage',
        usage: innermost,
      }
    }
    const text = entry.project.text(path)
    if (text === undefined)
      return undefined
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1
    const next = text.indexOf('\n', offset)
    let lineEnd = next === -1
      ? text.length
      : next
    if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13)
      lineEnd--
    // The last character and the true line end map to the annotation; one past
    // the line end must not resolve the next line's key.
    if (offset < lineEnd - 1 || offset > lineEnd)
      return undefined
    return lineEndKey(usages, entry.project.nodes(path), lineStart, offset)
  }

  /** Details an editor popup draws for the key under a position. */
  async keyInfo(params: P.PositionParams): Promise<P.KeyInfoResult | null> {
    await this.ready
    await this.flush(params.uri)
    const at = this.at({
      textDocument: { uri: params.uri },
      position: params.position,
    })
    if (!at)
      return null
    const target = this.keyInfoTarget(at.entry, at.path, at.offset)
    if (!target)
      return null
    const { project } = at.entry
    const file = ownedFile(project, at.path, target)
    const label = target.type === 'key'
      ? project.get(target.key, file)?.label
      : undefined
    const changes = target.type === 'key'
      ? project.locales.map(locale => project.history(target.key, locale, file))
      : []
    const outdated = target.type === 'key'
      ? new Set(project.analyze().coverage.filter(c => c.outdated.includes(target.key)).map(c => c.locale))
      : new Set<string>()
    const threads = target.type === 'key'
      ? project.reviews({
          key: target.key,
          ...file === undefined
            ? {}
            : { file },
          open: true,
        })
      : []
    // Usage counts belong to the message the key resolves to, not to every layer of its spelling.
    const usages = target.type === 'subtree'
      ? project.usages({ prefix: target.key }).length
      : project.get(target.key, file)?.usages.length ?? project.usages({ key: target.key }).length
    const totalUsages = target.type === 'subtree'
      ? usages
      : project.usages({ key: target.key }).length
    return {
      project: at.entry.name,
      key: target.key,
      type: target.type,
      ...file === undefined
        ? {}
        : { file },
      label,
      range: this.range(at.entry, at.path, target.range),
      locales: target.type === 'key'
        ? project.locales.map((locale, i) => {
            const message = project.lookup(target.key, locale, file)
            const change = changes[i]
            return {
              code: locale,
              flag: this.settings.showFlags
                ? project.localeInfo(locale).flag
                : undefined,
              value: display(message?.value),
              state: message?.state,
              changed: change
                ? changedAt(change).split('·')[0]?.trim() || undefined
                : undefined,
              outdated: outdated.has(locale),
              source: locale === project.sourceLocale,
              present: message !== undefined,
            }
          })
        : [],
      threads: threads.map(t => ({
        locale: t.locale,
        state: t.state!.replace('-', ' '),
      })),
      usages,
      totalUsages,
    }
  }

  async hover(params: TextDocumentPositionParams): Promise<Hover | null> {
    await this.ready
    await this.flush(params.textDocument.uri)
    const at = this.at(params)
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    const { project } = at.entry
    const file = ownedFile(project, at.path, target)
    const label = target.type === 'key'
      ? project.get(target.key, file)?.label
      : undefined
    const lines = [`**x18n** \`${target.key}\`${label === undefined
      ? ''
      : ` ${label.replace(/[\\`*_[\]|]/g, '\\$&')}`}`, '']
    if (target.type === 'key') {
      const changes = project.locales.map(locale => project.history(target.key, locale, file))
      const dated = changes.some(Boolean)
      const outdated = new Set(project.analyze().coverage.filter(c => c.outdated.includes(target.key)).map(c => c.locale))
      lines.push(dated ? '| | | |' : '| | |', dated ? '| --- | --- | --- |' : '| --- | --- |')
      project.locales.forEach((locale, i) => {
        const message = project.lookup(target.key, locale, file)
        const value = display(message?.value)
        const state = message?.state
          ? ` _(${message.state.replace('-', ' ')})_`
          : ''
        const change = changes[i]
        const changed = dated
          ? ` ${change
            ? changedAt(change).replace(/\|/g, '\\|')
            : ''}${outdated.has(locale)
            ? ' · **outdated**'
            : ''} |`
          : ''
        const flag = this.settings.showFlags
          ? project.localeInfo(locale).flag
          : undefined
        lines.push(`| ${flag ?? ''} ${locale} | ${localeValueText(project, value).replace(/\|/g, '\\|')}${state} |${changed}`)
      })
      const threads = project.reviews({
        key: target.key,
        ...file === undefined
          ? {}
          : { file },
        open: true,
      })
      if (threads.length > 0)
        lines.push('', `**Reviews** ${threads.map(t => `${t.locale}: ${t.state!.replace('-', ' ')}`).join(' · ')}`)
    }
    // Usage counts belong to the message the key resolves to, not to every layer of its spelling.
    const usages = target.type === 'subtree'
      ? project.usages({ prefix: target.key }).length
      : project.get(target.key, file)?.usages.length ?? project.usages({ key: target.key }).length
    const totalUsages = target.type === 'subtree'
      ? usages
      : project.usages({ key: target.key }).length
    const args = encodeURIComponent(JSON.stringify([
      {
        project: at.entry.name,
        key: target.key,
        ...file === undefined
          ? {}
          : { file },
      },
    ]))
    lines.push('', hoverSuffix(this.settings.hoverCommands, usages, totalUsages, args))
    return {
      contents: {
        kind: 'markdown',
        value: lines.join('\n'),
      },
      range: this.range(at.entry, at.path, target.range),
    }
  }

  async inlayHints(params: { textDocument: { uri: string }, range: Range }): Promise<InlayHint[]> {
    await this.ready
    await this.flush(params.textDocument.uri)
    const found = this.locate(params.textDocument.uri)
    if (!found)
      return []
    const { entry, path } = found
    const locale = this.displayLocale(entry)
    const text = this.text(entry, path)
    const index = createLineIndex(text)
    const start = index.offset(params.range.start)
    const end = index.offset(params.range.end)
    const hints: InlayHint[] = []
    for (const { usage } of entry.project.usages({ path })) {
      if (usage.key === undefined || usage.dynamic !== false || usage.range.start < start || usage.range.end > end)
        continue
      const value = valueText(entry.project, entry.project.lookup(usage.key, locale, usage.file)?.value, usage.paramValues)
      hints.push({
        // After the closing quote, when the key has one: `<p translate>key</p>` has none.
        position: index.position(usage.range.end + (/['"`]/.test(text[usage.range.end] ?? '')
          ? 1
          : 0)),
        label: value === undefined
          ? ' ⚠ missing'
          : ` ${truncate(value.replace(/\s*\n\s*/g, ' '), this.settings.annotationMaxLength)}`,
        paddingLeft: true,
      })
    }
    return hints
  }

  paramCompletions(entry: ServerProject, usage: Usage, text: string, offset: number): CompletionItem[] {
    if (usage.key === undefined || usage.dynamic !== false || usage.params === undefined || !usage.paramsRange || !inTopLevelParamsKey(text, usage.paramsRange, offset))
      return []
    const file = usage.layer === 'file'
      ? usage.file
      : undefined
    const present = new Set(usage.params)
    const params = entry.project.messageParams(usage.key, entry.project.sourceLocale, file)
    const before = text[offset - 1]
    const after = text[offset]
    const lead = before === '{' || before === ','
      ? ' '
      : ''
    const hasSpaceAfter = after !== undefined && /\s/.test(after)
    return params.flatMap(param => present.has(param.name)
      ? []
      : [
          {
            label: param.name,
            kind: CompletionItemKind.Property,
            detail: param.type,
            insertText: hasSpaceAfter
              ? `${lead}${propertyKey(param.name)}: `
              : `${lead}${escapeSnippet(propertyKey(param.name))}: $0 `,
            ...hasSpaceAfter
              ? {}
              : { insertTextFormat: InsertTextFormat.Snippet },
            filterText: param.name,
            sortText: `0${param.name}`,
          },
        ])
  }

  async completion(params: TextDocumentPositionParams): Promise<CompletionItem[]> {
    await this.ready
    await this.flush(params.textDocument.uri)
    const at = this.at(params)
    if (!at)
      return []
    const { entry, path } = at
    const found = findParamsUsage(entry.project, path, at.offset)
    if (found)
      return this.paramCompletions(entry, found.usage, this.text(entry, path), at.offset)
    const { project } = entry
    return project.keyCompletions(path, at.offset).map((candidate) => {
      const source = display(project.lookup(candidate.key, project.sourceLocale, candidate.file)?.value)
      return {
        label: candidate.insert,
        kind: CompletionItemKind.Text,
        ...source === undefined
          ? {}
          : { detail: source },
        textEdit: {
          range: this.range(at.entry, at.path, candidate.range),
          newText: candidate.insert,
        },
        filterText: candidate.insert,
        sortText: `0${candidate.insert}`,
        // The full key and project root survive namespace stripping;
        // resolve uses them for the all-locale docs.
        data: {
          project: at.entry.name,
          root: at.entry.root,
          key: candidate.key,
          ...candidate.file === undefined
            ? {}
            : { file: candidate.file },
        },
      }
    })
  }

  async signatureHelp(params: TextDocumentPositionParams): Promise<SignatureHelp | null> {
    await this.ready
    await this.flush(params.textDocument.uri)
    const at = this.at(params)
    if (!at)
      return null
    const { entry, path } = at
    const found = findSignatureUsage(entry.project, path, at.offset)
    if (!found)
      return null
    const { usage, paramsRange } = found
    const text = this.text(entry, path)
    const key = usage.key
    const knownKey = key !== undefined && usage.dynamic === false
    const file = usage.layer === 'file'
      ? usage.file
      : undefined
    const message = key !== undefined && usage.dynamic === false
      ? entry.project.lookup(key, entry.project.sourceLocale, file)
      : undefined
    const hasOtherArgs = (usage.callArgs?.length ?? 0) > 1
    if (key !== undefined && usage.dynamic === false && typeof message?.value === 'string' && (usage.paramsRange !== undefined || !hasOtherArgs)) {
      const messageParams = entry.project.messageParams(key, entry.project.sourceLocale, file)
      return messageSignatureHelp(usage, text, paramsRange, messageParams, at.offset)
    }
    return genericSignatureHelp(usage, text, knownKey, at.offset)
  }

  /**
   * Resolve a completion item to its all-locale documentation. Blink and other
   * clients ask only for the selected item, so the full translation table is
   * not part of every completion response.
   */
  async resolveCompletionItem(item: CompletionItem): Promise<CompletionItem> {
    await this.ready
    const data = item.data as { project?: string, root?: string, key?: string, file?: string } | undefined
    if (data?.key === undefined)
      return item
    const key = data.key as KeyString
    const entry = data.root !== undefined
      ? this.projects.find(project => project.root === data.root)
      : data.project !== undefined
        ? this.entryByName(data.project)
        : undefined
    if (!entry) {
      item.documentation = {
        kind: 'markdown',
        value: `**x18n** \`${key}\`\n\n_unknown project_`,
      }
      return item
    }
    if (entry.project.get(key, data.file) === undefined) {
      item.documentation = {
        kind: 'markdown',
        value: `**x18n** \`${key}\`\n\n_key no longer exists_`,
      }
      return item
    }
    const lines = [`**x18n** \`${key}\``]
    for (const locale of entry.project.locales) {
      const value = display(entry.project.lookup(key, locale, data.file)?.value)
      const flag = this.settings.showFlags
        ? entry.project.localeInfo(locale).flag
        : undefined
      lines.push(`- ${flag ?? ''} **${locale}** ${localeValueText(entry.project, value)}`)
    }
    item.documentation = {
      kind: 'markdown',
      value: lines.join('\n'),
    }
    return item
  }

  async codeActions(params: { textDocument: { uri: string }, range: Range, context: { diagnostics: Diagnostic[], only?: readonly string[] } }): Promise<CodeAction[]> {
    await this.ready
    await this.flush(params.textDocument.uri)
    const found = this.locate(params.textDocument.uri)
    if (!found)
      return []
    const { entry, path } = found
    const text = this.text(entry, path)
    const index = createLineIndex(text)
    const start = index.offset(params.range.start)
    const end = index.offset(params.range.end)
    const actions: CodeAction[] = []
    for (const d of entry.project.analyze().diagnostics) {
      if (!d.location || d.location.path !== path || d.location.range.end < start || d.location.range.start > end)
        continue
      for (const fix of d.fixes) {
        try {
          const plan = entry.project.plan(fix.ops)
          // A fix that the plan skips, with a warning, changes nothing: offering it would be a click that does nothing.
          if (plan.changes.length > 0) {
            actions.push({
              title: fix.title,
              kind: CodeActionKind.QuickFix,
              edit: this.workspaceEdit(entry, plan),
            })
          }
        }
        catch {
          // A fix that cannot be planned is not offered. The others still show.
        }
      }
    }
    const all = [
      ...actions,
      ...this.extractActions(entry, path, start, end),
      ...this.inlineActions(entry, path, start, end),
    ]
    // A client that asks for one kind gets that kind only: `refactor` covers `refactor.inline`, not `quickfix`.
    const only = params.context.only
    return only === undefined || only.length === 0
      ? all
      : all.filter(action => action.kind !== undefined && only.some(kind => action.kind === kind || action.kind!.startsWith(`${kind}.`)))
  }

  /** Inline a static call that passes no argument as its display-locale text, when the context can hold a plain string. */
  inlineActions(entry: ServerProject, path: string, start: number, end: number): CodeAction[] {
    const { project } = entry
    const text = this.text(entry, path)
    const locale = this.displayLocale(entry)
    const actions: CodeAction[] = []
    const seen = new Set<string>()
    for (const { usage } of project.usages({ path })) {
      const expression = usage.expression
      // `te` answers a boolean and `tm` returns the subtree, so their value cannot replace the call.
      if (expression === undefined || usage.key === undefined || usage.dynamic !== false || usage.text === false)
        continue
      if (expression.start > end || expression.end < start)
        continue
      // The key, then only an optional trailing comma: any other argument can pick the locale or carry
      // params, and inlining the whole call would drop it.
      if (!/^['"`][\s,]*\)$/.test(text.slice(usage.range.end, expression.end)))
        continue
      const id = `${expression.start}:${expression.end}`
      if (seen.has(id))
        continue
      const value = project.staticText(usage.key, locale)?.value
      const context = value === undefined
        ? undefined
        : inlineContext(text, path, expression)
      const newText = value === undefined || context === undefined
        ? undefined
        : inlineReplacement(value, context)
      if (value === undefined || newText === undefined)
        continue
      seen.add(id)
      actions.push({
        title: `Inline "${truncate(value.replace(/\s+/g, ' '), 30)}" (${locale})`,
        kind: CodeActionKind.RefactorInline,
        edit: {
          changes: {
            [this.uriOf(entry, path)]: [
              {
                range: this.range(entry, path, expression),
                newText,
              },
            ],
          },
        },
      })
    }
    return actions
  }

  extractActions(entry: ServerProject, path: string, start: number, end: number): CodeAction[] {
    const { project } = entry
    if (project.nodes(path).length > 0)
      return []
    const candidates = findCandidates(project, {
      files: [path],
    })
    const inRange = candidates.filter(c => c.path === path && c.range.start <= end && c.range.end >= start)
    const actions: CodeAction[] = []
    const extractData = (list: readonly ExtractCandidate[]): ExtractActionData => ({
      x18n: 'extract',
      uri: this.uriOf(entry, path),
      items: list.map(candidate => ({
        path: candidate.path,
        range: candidate.range,
        original: candidate.original,
        key: candidate.key,
        value: candidate.value,
        replacement: candidate.replacement,
        imports: candidate.imports,
      })),
    })
    const extractEdit = (list: readonly ExtractCandidate[]): WorkspaceEdit | undefined => {
      try {
        return this.workspaceEdit(entry, project.plan([
          {
            type: 'extract',
            items: extractItems(project, list),
          },
        ]))
      }
      catch {
        return undefined
      }
    }
    const text = this.text(entry, path)
    const index = createLineIndex(text)
    for (const candidate of inRange) {
      const data = extractData([candidate])
      const extracted = extractEdit([candidate])
      if (extracted) {
        const action: CodeAction = {
          title: `Extract "${truncate(candidate.text, 30)}" to ${candidate.key}`,
          kind: CodeActionKind.RefactorExtract,
          data,
        }
        if (!this.resolveExtractEdit)
          action.edit = extracted
        actions.push(action)
      }
      const line = index.position(candidate.range.start).line
      const indent = /^\s*/.exec(index.line(line))?.[0] ?? ''
      const markup = /-(?:text|attribute)$/.test(candidate.kind) && !candidate.kind.startsWith('js')
      const comment = markup ? '<!-- x18n-ignore -->' : '// x18n-ignore'
      actions.push({
        title: `Ignore "${truncate(candidate.text, 30)}"`,
        kind: CodeActionKind.QuickFix,
        edit: {
          changes: {
            [this.uriOf(entry, path)]: [
              {
                range: {
                  start: { line, character: 0 },
                  end: { line, character: 0 },
                },
                newText: `${indent}${comment}\n`,
              },
            ],
          },
        },
      })
    }
    if (inRange.length > 0 && candidates.length > 1) {
      const data = extractData(candidates)
      const all = extractEdit(candidates)
      if (all) {
        const action: CodeAction = {
          title: `Extract all ${candidates.length} hard strings in this file`,
          kind: CodeActionKind.RefactorExtract,
          data,
        }
        if (!this.resolveExtractEdit)
          action.edit = all
        actions.push(action)
      }
    }
    return actions
  }

  currentExtractItems(project: Project, items: ExtractActionData['items']): ExtractCandidate[] | undefined {
    const paths = [
      ...new Set(items.map(item => item.path)),
    ]
    const current = findCandidates(project, { files: paths })
    const matched: ExtractCandidate[] = []
    for (const item of items) {
      const found = current.find(candidate =>
        candidate.path === item.path
        && candidate.range.start === item.range.start
        && candidate.range.end === item.range.end
        && candidate.original === item.original
        && candidate.key === item.key
        && candidate.value === item.value
        && candidate.replacement === item.replacement
        && JSON.stringify(candidate.imports) === JSON.stringify(item.imports),
      )
      if (!found)
        return undefined
      matched.push(found)
    }
    return matched
  }

  async resolveCodeAction(action: CodeAction): Promise<CodeAction> {
    await this.ready
    const data = action.data as ExtractActionData | undefined
    if (data?.x18n !== 'extract')
      return action
    const found = this.locate(data.uri)
    if (!found)
      return action
    await this.flush(data.uri)
    const items = this.currentExtractItems(found.entry.project, data.items)
    if (!items)
      return action
    try {
      const edit = this.workspaceEdit(found.entry, found.entry.project.plan([
        {
          type: 'extract',
          items: extractItems(found.entry.project, items),
        },
      ]))
      return { ...action, edit }
    }
    catch {
      return action
    }
  }

  async documentSymbols(params: { textDocument: { uri: string } }): Promise<DocumentSymbol[]> {
    await this.ready
    const found = this.locate(params.textDocument.uri)
    if (!found)
      return []
    const { entry, path } = found
    const roots: DocumentSymbol[] = []
    const stack: { key: string, symbol: DocumentSymbol }[] = []
    const joiner = entry.project.config.keySeparator || '.'
    for (const node of entry.project.nodes(path)) {
      while (stack.length && !node.key.startsWith(`${stack.at(-1)!.key}${joiner}`))
        stack.pop()
      const parentKey = stack.at(-1)?.key
      const symbol: DocumentSymbol = {
        name: parentKey
          ? node.key.slice(parentKey.length + joiner.length)
          : node.key,
        detail: node.leaf
          ? display(entry.project.message(node.key, node.locale)?.value) ?? ''
          : '',
        kind: node.leaf ? SymbolKind.String : SymbolKind.Namespace,
        range: this.range(entry, path, {
          start: node.range.key.start,
          end: Math.max(node.range.value.end, node.range.key.end),
        }),
        selectionRange: this.range(entry, path, node.range.key),
        children: [],
      }
      if (stack.length)
        stack.at(-1)!.symbol.children!.push(symbol)
      else
        roots.push(symbol)
      if (!node.leaf)
        stack.push({ key: node.key, symbol })
    }
    return roots
  }

  async workspaceSymbols(params: { query: string }): Promise<SymbolInformation[]> {
    await this.ready
    const query = params.query.toLowerCase()
    const out: SymbolInformation[] = []
    for (const entry of this.projects) {
      for (const key of entry.project.keys()) {
        const value = display(entry.project.message(key, entry.project.sourceLocale)?.value) ?? ''
        if (query && !key.toLowerCase().includes(query) && !value.toLowerCase().includes(query))
          continue
        const node = entry.project.locations(key)[0]
        if (node) {
          out.push({
            name: key,
            kind: SymbolKind.String,
            containerName: value,
            location: this.entryLocation(entry, node),
          })
        }
        if (out.length >= 500)
          return out
      }
    }
    return out
  }

  async codeLenses(params: { textDocument: { uri: string } }): Promise<CodeLens[]> {
    await this.ready
    const found = this.locate(params.textDocument.uri)
    if (!this.settings.codeLens || !found)
      return []
    const { entry, path } = found
    return entry.project.nodes(path).filter(node => node.leaf).map((node) => {
      const info = entry.project.get(node.key)
      const used = info?.usages.length ?? 0
      const missing = info?.missing ?? []
      const title = `used ${used} time${used === 1
        ? ''
        : 's'}${missing.length
        ? ` · missing in ${missing.join(', ')}`
        : ''}`
      return {
        range: this.range(entry, path, node.range.key),
        command: { title, command: '' },
      }
    })
  }

  async executeCommand(params: { command: string, arguments?: unknown[] }): Promise<unknown> {
    await this.ready
    const arg: unknown = params.arguments?.[0]
    if (params.command === commands.deleteUnused) {
      const project = (arg as { project?: unknown } | undefined)?.project // client-supplied
      return this.deleteUnused(typeof project === 'string'
        ? project
        : undefined)
    }
    if (typeof arg !== 'object' || arg === null)
      return null
    const input = arg as { project?: string, key?: string, file?: string, locale?: string, value?: string, to?: string, uri?: string, id?: string, review?: string, text?: string, suggestion?: string } // client-supplied; fields checked below
    if (params.command === commands.review || params.command === commands.resolveReview || params.command === commands.applySuggestion)
      return this.reviewCommand(params.command, input)
    if (params.command === commands.extract && typeof input.uri === 'string')
      return this.extractFile(input.uri)
    if (params.command === commands.migrateI18nAlly && typeof input.uri === 'string')
      return migrateI18nAlly(fileURLToPath(input.uri))
    const entry = this.entryByName(input.project)
    if (!entry || typeof input.key !== 'string')
      return null
    const key = entry.project.parseKey(input.key)
    if (params.command === commands.addMissingKey) {
      return this.addMissingKey(entry, key, typeof input.file === 'string'
        ? input.file
        : undefined)
    }
    let op: EditOp | undefined
    if (params.command === commands.set && typeof input.value === 'string') {
      op = {
        type: 'set',
        key,
        ...typeof input.file === 'string'
          ? { file: input.file }
          : {},
        locale: input.locale ?? entry.project.sourceLocale,
        value: input.value,
      }
    }
    else if (params.command === commands.delete) {
      op = {
        type: 'delete',
        key,
        ...typeof input.file === 'string'
          ? { file: input.file }
          : {},
        locales: input.locale
          ? [input.locale]
          : 'all',
      }
    }
    else if (params.command === commands.renamePrefix && typeof input.to === 'string') {
      op = {
        type: 'rename-prefix',
        from: key,
        to: entry.project.parseKey(input.to),
      }
    }
    if (!op)
      return null
    const edit = this.workspaceEdit(entry, this.plan(entry.project, [op]))
    await this.connection.workspace.applyEdit(edit)
    return edit
  }

  async addMissingKey(entry: ServerProject, key: KeyString, file: string | undefined): Promise<boolean> {
    const diagnostic = entry.project.analyze().diagnostics.find(d => d.code === 'x18n:missing-key' && d.key === key && d.file === file)
    const fix = diagnostic?.fixes.find(candidate => candidate.ops.length > 0)
    if (!fix)
      return false
    const plan = this.plan(entry.project, fix.ops)
    if (plan.changes.length === 0)
      return false
    const edit = this.workspaceEdit(entry, plan)
    await this.connection.workspace.applyEdit(edit)
    return true
  }

  /** Review commands write at once: a comment is not an edit to review in the editor. */
  async reviewCommand(command: string, input: { project?: string, key?: string, file?: string, locale?: string, id?: string, review?: string, text?: string, suggestion?: string }): Promise<{ revision: number } | null> {
    const entry = this.entryByName(input.project)
    if (!entry)
      return null
    const { project } = entry
    const review = reviewTypes.find(type => type === input.review)
    let op: EditOp | undefined
    if (command === commands.review && typeof input.key === 'string' && typeof input.locale === 'string' && review) {
      op = {
        type: 'review',
        key: project.parseKey(input.key),
        ...typeof input.file === 'string'
          ? { file: input.file }
          : {},
        locale: input.locale,
        review,
        text: typeof input.text === 'string'
          ? input.text
          : undefined,
        suggestion: typeof input.suggestion === 'string'
          ? input.suggestion
          : undefined,
        author: await project.reviewAuthor(),
      }
    }
    else if (typeof input.id === 'string') {
      op = command === commands.resolveReview
        ? { type: 'resolve-review', id: input.id }
        : { type: 'apply-suggestion', id: input.id }
    }
    if (!op)
      return null
    try {
      return { revision: (await project.apply(this.plan(project, [op]))).revision }
    }
    catch (error) {
      throw isX18nError(error)
        ? new ResponseError(1, `${error.message}. ${error.fix}`)
        : error
    }
  }

  reviews(params: P.ReviewsParams): P.ReviewsResult {
    const entries = params.project === undefined
      ? this.projects
      : this.projects.filter(p => p.name === params.project)
    return {
      threads: entries.flatMap(entry => entry.project.reviews({
        key: params.key === undefined
          ? undefined
          : entry.project.parseKey(params.key),
        file: params.file,
        locale: params.locale,
        open: params.open,
      }).map((thread): P.ReviewThreadInfo => {
        const message = entry.project.message(thread.key, thread.locale, thread.file)
        const path = message === undefined
          ? undefined
          : entry.project.resources.find(r => r.id === message.resource)?.path
        const node = entry.project.locations(thread.key).find(n => n.locale === thread.locale && n.leaf && (path === undefined || n.path === path))
        return {
          ...thread,
          project: entry.name,
          location: node && this.entryLocation(entry, node),
        }
      })),
    }
  }

  async extractFile(uri: string): Promise<WorkspaceEdit | null> {
    const found = this.locate(uri)
    if (!found)
      return null
    const { entry, path } = found
    const candidates = findCandidates(entry.project, {
      files: [path],
    }).filter(candidate => candidate.path === path)
    if (candidates.length === 0)
      return null
    const edit = this.workspaceEdit(entry, this.plan(entry.project, [
      {
        type: 'extract',
        items: extractItems(entry.project, candidates),
      },
    ]))
    await this.connection.workspace.applyEdit(edit)
    return edit
  }

  /** ---- Custom protocol ---- */
  entryByName(name: string | undefined): ServerProject | undefined {
    return name === undefined
      ? this.projects[0]
      : this.projects.find(p => p.name === name)
  }

  /** `x18n doctor` for every folder: load errors, then how each project was understood. */
  explain(): string {
    if (this.folders.length === 0)
      return 'No workspace folder is open.'
    return [
      ...this.failures.map(({ folder, error }) => [
        `# ${folder}`,
        `error: ${error.name} ${error.why}`,
        ...error.fix
          ? [
              `fix: ${error.fix}`,
            ]
          : [],
      ].join('\n')),
      ...this.projects.map(entry => renderExplanation(entry.project.explain(), entry.configFile)),
    ].join('\n\n')
  }

  projectInfos(): P.ProjectInfo[] {
    return this.projects.map(entry => ({
      name: entry.name,
      root: entry.root,
      sourceLocale: entry.project.sourceLocale,
      locales: entry.project.locales.map(code => ({ code, displayName: entry.project.localeInfo(code).displayName, flag: entry.project.localeInfo(code).flag })),
      displayLocale: this.displayLocale(entry),
      keys: entry.project.keys().length,
    }))
  }

  async keyAt(params: P.PositionParams): Promise<P.KeyAtResult | null> {
    await this.ready
    const at = this.at({
      textDocument: { uri: params.uri },
      position: params.position,
    })
    const target = at && at.entry.project.keyAt(at.path, at.offset)
    if (!at || !target)
      return null
    const file = ownedFile(at.entry.project, at.path, target)
    return {
      project: at.entry.name,
      key: target.key,
      type: target.type,
      ...file === undefined
        ? {}
        : { file },
      range: this.range(at.entry, at.path, target.range),
    }
  }

  tree(params: P.TreeParams): P.TreeNode[] {
    const entry = this.entryByName(params.project)
    if (!entry)
      return []
    const { project } = entry
    const locale = this.displayLocale(entry)
    const parent = params.parent
    const children = new Map<string, TreeEntry[]>()
    // Literal keys (`keySeparator: false`) have no children; only namespaces group them.
    const separator = project.config.keySeparator
    const joiner = separator || '.'
    for (const entry of treeEntries(project)) {
      const child = treeChildOf(entry.key, parent, project, separator, joiner)
      if (child === undefined)
        continue
      const list = children.get(child) ?? []
      children.set(child, list)
      list.push(entry)
    }
    const others = project.locales.filter(l => l !== project.sourceLocale)
    return [...children].map(([key, entries]) => {
      const leaf = entries.length === 1 && entries[0]!.key === key
      const missingKey = leaf && entries[0]!.missing
      const definedEntries = entries.filter(entry => !entry.missing)
      const filled = (k: KeyString, l: string): boolean => !['', undefined].includes(display(project.message(k, l)?.value))
      const translated = definedEntries.reduce((sum, entry) => sum + others.filter(l => filled(entry.key, l)).length, 0)
      return {
        key,
        label: key.slice((parent?.length ?? -1) + 1).replace(/:$/, '') || key,
        leaf,
        translated,
        total: definedEntries.length * others.length,
        value: leaf && !missingKey
          ? display(project.message(key, locale)?.value)
          : undefined,
        ...missingKey
          ? { missingKey: true }
          : {},
        ...missingKey && entries[0]!.file !== undefined
          ? { file: entries[0]!.file }
          : {},
      }
    })
  }

  progress(): P.ProgressResult {
    return {
      projects: this.projects.map(entry => ({
        name: entry.name,
        locales: entry.project.analyze().coverage.map(c => ({
          locale: c.locale,
          translated: c.translated,
          total: c.total,
          missing: c.missing,
          empty: c.empty,
        })),
      })),
    }
  }

  async fileKeys(params: P.DocumentParams): Promise<P.FileKeysResult> {
    await this.ready
    const found = this.locate(params.uri)
    if (!found)
      return { keys: [], hardStrings: [] }
    const { entry, path } = found
    const locale = this.displayLocale(entry)
    const isResource = entry.project.nodes(path).length > 0
    // The file layer that owns a key of this document: the component itself, or a host of a `src` block.
    const ownerOf = (key: string): string | undefined => layerOwnerOf(entry.project, path, key)
    const keys: P.FileKey[] = isResource
      ? entry.project.nodes(path).filter(n => n.leaf).map((n) => {
          const file = ownerOf(n.key)
          const info = entry.project.get(n.key, file)
          return {
            key: n.key,
            range: this.range(entry, path, n.range.key),
            value: display(entry.project.lookup(n.key, locale, file)?.value),
            missing: (info?.missing.length ?? 0) > 0,
            dynamic: false,
            usages: info?.usages.length ?? 0,
          }
        })
      : entry.project.usages({ path }).flatMap(({ usage }) => {
          if (usage.key === undefined)
            return []
          const key = usage.key
          // Count the calls that resolve to the same message as this usage.
          const file = usage.file !== undefined && entry.project.keys({ file: usage.file }).includes(key)
            ? usage.file
            : undefined
          return [
            {
              key,
              range: this.range(entry, path, usage.range),
              value: display(entry.project.lookup(key, locale, usage.file)?.value),
              missing: usage.dynamic === false && entry.project.lookup(key, entry.project.sourceLocale, usage.file) === undefined,
              dynamic: usage.dynamic !== false,
              ...usage.dynamic === false
                ? { usages: entry.project.get(key, file)?.usages.length ?? entry.project.usages({ key }).length }
                : {},
            },
          ]
        })
    const hardStrings = entry.project.hardStrings(path).map(h => ({
      text: h.text,
      range: this.range(entry, path, h.range),
    }))
    return { keys, hardStrings }
  }

  unusedEntries(project: string | undefined): ServerProject[] {
    if (project === undefined)
      return this.projects
    const entry = this.entryByName(project)
    if (!entry)
      throw new ResponseError(1, `Unknown project "${project}".`)
    return [entry]
  }

  unusedDeletion(params: P.UnusedDeletionParams): P.UnusedDeletionResult {
    return {
      projects: this.unusedEntries(params.project).map((entry) => {
        const deletion = entry.project.planUnused()
        const nodes = (key: string): ResourceNode[] => entry.project.locations(key).filter(node => node.leaf)
        return {
          project: entry.name,
          keys: deletion.keys.map(k => ({
            key: k.key,
            ...k.file === undefined
              ? {}
              : { file: k.file },
            locations: k.messages.flatMap(m => nodes(k.key)
              .filter(node => node.locale === m.locale && node.path === m.path)
              .map(node => this.entryLocation(entry, node))),
          })),
          kept: deletion.kept.map(k => ({
            key: k.key,
            ...k.file === undefined
              ? {}
              : { file: k.file },
            usages: k.usages.map(u => this.location(entry, u.path, u.range)),
          })),
          warnings: deletion.plan.warnings,
        }
      }),
    }
  }

  /** Applies the bulk delete as one editor edit, so it can be undone and saved like a rename. */
  async deleteUnused(project: string | undefined): Promise<WorkspaceEdit | null> {
    const documentChanges = this.unusedEntries(project).flatMap(entry =>
      this.workspaceEdit(entry, entry.project.planUnused().plan).documentChanges ?? [])
    if (documentChanges.length === 0)
      return null
    const edit: WorkspaceEdit = { documentChanges }
    await this.connection.workspace.applyEdit(edit)
    return edit
  }

  usageReport(): P.UsageReportResult {
    const unused: P.UsageReportResult['unused'][number][] = []
    const missing: P.UsageReportResult['missing'][number][] = []
    for (const entry of this.projects) {
      const analysis = entry.project.analyze()
      for (const key of analysis.unused) {
        const node = entry.project.locations(key)[0]
        unused.push({
          project: entry.name,
          key,
          location: node
            ? this.entryLocation(entry, node)
            : undefined,
        })
      }
      const byKey = new Map<string, Location[]>()
      for (const usage of analysis.undefinedUsages) {
        const list = byKey.get(usage.key!) ?? []
        byKey.set(usage.key!, list)
        list.push(this.location(entry, usage.path, usage.range))
      }
      for (const [key, locations] of byKey)
        missing.push({ project: entry.name, key, locations })
    }
    const order = (a: { project: string, key: string }, b: { project: string, key: string }): number =>
      a.project.localeCompare(b.project) || (a.key < b.key
        ? -1
        : a.key > b.key
          ? 1
          : 0)
    return {
      unused: unused.sort(order),
      missing: missing.sort(order),
    }
  }

  /** Matches of every project, best first. */
  search(params: P.SearchParams): P.SearchMatch[] {
    const found = this.projects.flatMap(entry => entry.project.search(params.query, params).map(match => ({ entry, match })))
    return found.sort((a, b) => b.match.score - a.match.score).slice(0, 100).map(({ entry, match }) => {
      const { project } = entry
      const nodes = project.locations(match.key).filter(node => node.locale === match.locale)
      // A block message sits in the component, so prefer the node of the layer the match names.
      const node = match.file === undefined
        ? nodes[0]
        : nodes.find(found => found.path === match.file) ?? nodes[0]
      return {
        project: entry.name,
        key: match.key,
        ...match.file === undefined
          ? {}
          : { file: match.file },
        locale: match.locale,
        value: match.value,
        definition: node && this.entryLocation(entry, node),
        usages: (project.get(match.key, match.file)?.usages ?? []).map(m => this.location(entry, m.usage.path, m.usage.range)),
      }
    })
  }

  async decorations(params: P.DocumentParams): Promise<P.DecorationsResult> {
    await this.ready
    await this.flush(params.uri)
    const found = this.locate(params.uri)
    if (!found)
      return { locale: this.settings.displayLocale ?? '', decorations: [] }
    const { entry, path } = found
    const locale = this.displayLocale(entry)
    return {
      locale,
      decorations: entry.project.usages({ path }).flatMap(({ usage }) => {
        if (usage.key === undefined)
          return []
        const stored = entry.project.lookup(usage.key, locale, usage.file)?.value
        const value = valueText(entry.project, stored, usage.paramValues)
        const state = usage.dynamic !== false
          ? 'dynamic' as const
          : value === undefined
            ? 'missing' as const
            : 'ok' as const
        return [
          {
            range: this.range(entry, path, usage.range),
            ...usage.expression
              ? {
                  expression: this.range(entry, path, usage.expression),
                }
              : {},
            key: usage.key,
            value,
            state,
          },
        ]
      }),
    }
  }
}

/** Registers the x18n handlers on a connection. The caller owns transport and `listen()`. */
export function setupServer(connection: Connection, options: ServerOptions = {}): void {
  // The UI pulls in devframe; load it on the first `x18n/openUi` only.
  let ui: Promise<UiServers> | undefined
  const openUi = options.openUi ?? (async (entry: ServerProject) => (await (ui ??= import('./ui').then(m => m.createUiServers(connection)))).open(entry))
  connection.onShutdown(async () => {
    await (await ui)?.close()
  })
  const server = new Server(connection, options)
  server.documents.listen(connection)
  connection.onInitialize(params => server.initialize(params))
  connection.onInitialized(() => void server.initialized())
  server.documents.onDidChangeContent(({ document }) => server.schedule(document.uri, () => server.changed(document.uri, document.getText())))
  server.documents.onDidClose(({ document }) => server.schedule(document.uri, () => server.changed(document.uri, undefined)))
  connection.onDidChangeWatchedFiles(params => server.queueWatched(params.changes))
  connection.onDefinition(params => server.definition(params))
  connection.onImplementation(params => server.implementation(params))
  connection.onReferences(params => server.references(params))
  connection.onPrepareRename(params => server.prepareRename(params))
  connection.onRenameRequest(params => server.rename(params))
  connection.onHover(params => server.hover(params))
  connection.languages.inlayHint.on(params => server.inlayHints(params))
  connection.onCompletion(params => server.completion(params))
  connection.onCompletionResolve(item => server.resolveCompletionItem(item))
  connection.onSignatureHelp(params => server.signatureHelp(params))
  connection.onCodeAction(params => server.codeActions(params))
  connection.onCodeActionResolve(action => server.resolveCodeAction(action))
  connection.onDocumentSymbol(params => server.documentSymbols(params))
  connection.onWorkspaceSymbol(params => server.workspaceSymbols(params))
  connection.onCodeLens(params => server.codeLenses(params))
  connection.onExecuteCommand(params => server.executeCommand(params))
  connection.onRequest(methods.projects, async () => {
    await server.ready
    return server.projectInfos()
  })
  connection.onRequest(methods.keyAt, (params: P.PositionParams) => server.keyAt(params))
  connection.onRequest(methods.keyInfo, (params: P.PositionParams) => server.keyInfo(params))
  connection.onRequest(methods.tree, async (params: P.TreeParams) => {
    await server.ready
    return server.tree(params ?? {})
  })
  connection.onRequest(methods.progress, async () => {
    await server.ready
    return server.progress()
  })
  connection.onRequest(methods.fileKeys, (params: P.DocumentParams) => server.fileKeys(params))
  connection.onRequest(methods.usageReport, async () => {
    await server.ready
    return server.usageReport()
  })
  connection.onRequest(methods.unusedDeletion, async (params: P.UnusedDeletionParams | undefined) => {
    await server.ready
    return server.unusedDeletion(params ?? {})
  })
  connection.onRequest(methods.search, async (params: P.SearchParams) => {
    await server.ready
    return server.search(params)
  })
  connection.onRequest(methods.decorations, (params: P.DocumentParams) => server.decorations(params))
  connection.onNotification(methods.setDisplayLocale, (params: P.SetDisplayLocaleParams) => {
    server.settings.displayLocale = params.locale
    void connection.languages.inlayHint.refresh().catch(() => undefined)
  })
  connection.onRequest(methods.openUi, async (params: P.OpenUiParams) => {
    await server.ready
    const entry = server.entryByName(params?.project)
    if (!entry)
      throw new ResponseError(1, `No project "${params?.project ?? ''}" in this server.`)
    return openUi(entry)
  })
  connection.onRequest(methods.reviews, async (params: P.ReviewsParams | undefined) => {
    await server.ready
    return server.reviews(params ?? {})
  })
  connection.onRequest(methods.explain, async () => {
    await server.ready
    return server.explain()
  })
  connection.onRequest(methods.translatePrompt, async (params: P.TranslatePromptParams) => {
    await server.ready
    const entry = server.entryByName(params.project)
    if (!entry)
      throw new ResponseError(1, `Unknown project "${params.project}".`)
    return renderPrompt(entry.project.prompt('translate', params.locale, { keys: params.keys }))
  })
}
