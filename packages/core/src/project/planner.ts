import type { MutableTree } from '../message-tree'
import type { PluginRegistry } from '../plugins'
import type { KeySeparator, ResolvedConfig } from '../types/config'
import type { FileEvent, Host } from '../types/host'
import type { EditOp, ExtractItem, KeyId, KeyString, LocaleCode, Message, MessageLeaf, MessageNode, MessageTree, Resource, TextEdit, Usage } from '../types/model'
import type { Format, KeyFile, MessageOp, ReviewEdit } from '../types/plugin'
import type { Answers, ApplyResult, Decision, FileChange, Plan, ProjectChange, UsageMatch } from '../types/project'
import type { ReviewData, ReviewStore } from '../types/review'
import type { ResourceState } from './analysis'
import { errors, isX18nError } from '../errors'
import { isKeyUnder, joinKey, keyJoiner, keySeparatorOf, replaceKeyPrefix, splitKey, splitKeyPath, splitNamespace } from '../keys'
import { applyMessageOpsInPlace, childOf, cloneTree, indexName, isEmptyNode, isMessageLeaf, pathId, sortTree, walkLeaves } from '../message-tree'
import { applyTextEdits, diffText, hashText } from '../text'
import { findReview, noReviews, ReviewDraft, reviewId, sortReviews, sourceHash, valueHash, valueText } from './reviews'

interface PlannerState {
  readonly revision: number
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  readonly fallbacks: Readonly<Record<LocaleCode, LocaleCode>>
  readonly namespaced: boolean
  readonly resources: readonly ResourceState[]
  readonly fileTexts: ReadonlyMap<string, string>
  /** Undefined when reviews are off or the review file cannot be read; `reviewProblem` says why. */
  readonly reviews: ReviewSource | undefined
  readonly reviewProblem: string | undefined
}

export interface ReviewSource {
  readonly store: ReviewStore
  readonly file: string
  /** Undefined while the file does not exist. */
  readonly text: string | undefined
  readonly data: ReviewData
}

export interface PlannerOptions {
  readonly host: Host
  readonly config: ResolvedConfig
  readonly registry: PluginRegistry
  readonly state: () => PlannerState
  readonly message: (key: KeyString, locale: LocaleCode) => Message | undefined
  readonly messages: (key: KeyString) => ReadonlyMap<LocaleCode, readonly Message[]> | undefined
  readonly allKeys: () => readonly KeyString[]
  readonly parents: () => ReadonlySet<KeyString>
  readonly keyIdFor: (target: Pick<Target, 'namespace' | 'keySeparator'>, path: readonly string[]) => KeyId
  readonly readTree: (target: Target, raw: MessageTree) => MessageTree
  readonly usageMatches: (query: { key?: KeyString, prefix?: KeyString }) => UsageMatch[]
  readonly text: (path: string) => string | undefined
  readonly basesOf: (key: KeyString) => readonly KeyString[]
  /** Stored path of a key path in a (maybe new) resource, through resource transforms. */
  readonly toStored: (target: { readonly path: string, readonly locale: LocaleCode, readonly namespace: string | undefined }, path: readonly string[]) => string[]
  /** A path for a new resource from the locale finders' `resolveNew`. */
  readonly resolveNew: (locale: LocaleCode, namespace: string | undefined, model: Resource | undefined) => string | undefined
  /** The file of one key from the locale finders' `resolveKey`. */
  readonly resolveKey: (key: KeyString, locale: LocaleCode) => KeyFile | undefined
  readonly update: (events: readonly FileEvent[]) => Promise<ProjectChange | undefined>
}

interface Target {
  readonly id: string
  readonly path: string
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  readonly keySeparator?: KeySeparator | undefined
  readonly format: Format
  /** Set for resources that already exist. */
  readonly state: ResourceState | undefined
}

interface Work {
  readonly target: Target
  /** A copy of the resource's raw tree with the planned ops applied; the raw tree is never mutated. */
  readonly tree: MutableTree
  /** `isFlatTree` of `tree`, kept until an op changes what it depends on. */
  flat?: boolean | undefined
  readonly ops: MessageOp[]
  /** In-place renames of the last key segment: the key text range and the new text. */
  keyRenames: TextEdit[] | undefined
  formatOnly: boolean
}

interface RenameConflict {
  readonly key: KeyString
  readonly blocker: KeyString
  readonly target: Pick<Target, 'id' | 'path'>
  /** Absent for a logical destination reserved in every resource. */
  readonly path?: readonly string[]
}

type MessagesByLocale = ReadonlyMap<LocaleCode, readonly Message[]>
type ResourceLocation = Pick<Target, 'id' | 'path' | 'locale' | 'namespace' | 'keySeparator'>

interface Placement {
  readonly decision: Decision
  target: Target
  path: readonly string[]
}

const safeSegment = /^[\w-]+$/
const safeFlat = /^[\w.-]+$/

function commonPrefix(a: readonly string[], b: readonly string[]): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i])
    i++
  return i
}

function overlappingPaths(a: readonly string[], b: readonly string[]): boolean {
  return commonPrefix(a, b) === Math.min(a.length, b.length)
}

function nodeAt(tree: MessageTree, path: readonly string[]): MessageNode | undefined {
  let node: MessageNode | undefined = tree
  for (const segment of path) {
    if (node === undefined || isMessageLeaf(node))
      return undefined
    node = childOf(node, segment)
  }
  return node
}

type Shape = readonly ('array' | 'object')[]

/** What each parent on `path` is in `tree`: the `shape` of a `set` that rebuilds the path. Undefined when no parent is an array. */
function shapeOf(tree: MessageTree, path: readonly string[]): Shape | undefined {
  const shape = path.slice(0, -1).map((_, i) => Array.isArray(nodeAt(tree, path.slice(0, i + 1)))
    ? 'array' as const
    : 'object' as const)
  return shape.includes('array')
    ? shape
    : undefined
}

/**
 * Why setting `path` would damage an array in `tree`: `gap` for an item past the end, which an array that is new in the file
 * counts as well (its first item comes first), and `name` for a name that is not an index, which would replace the whole array.
 * A typo such as `list[99999999]` must not fill the gap with empty messages, and `list.foo` must not delete the items.
 */
function arrayConflict(tree: MessageTree, path: readonly string[], shape: Shape | undefined): 'gap' | 'name' | undefined {
  let node: MessageNode | undefined = tree
  for (const [depth, segment] of path.entries()) {
    const container: MessageTree | readonly MessageNode[] | undefined = node === undefined || isMessageLeaf(node)
      ? undefined
      : node
    // A parent that is not there is built as the shape says, and an array starts empty.
    const length = container === undefined
      ? shape?.[depth - 1] === 'array'
        ? 0
        : undefined
      : Array.isArray(container)
        ? container.length
        : undefined
    if (length !== undefined) {
      if (!indexName.test(segment) && (container !== undefined || shape?.[depth - 1] === 'array'))
        return 'name'
      if (indexName.test(segment) && Number(segment) > length)
        return 'gap'
    }
    node = container && childOf(container, segment)
  }
  return undefined
}

/** The shape a moved node had, for its new path: the node and everything below it keep theirs, new parents are objects. */
function movedShape(source: MessageTree, from: readonly string[], to: readonly string[], below: number): Shape | undefined {
  const offset = from.length - to.length
  const shape = to.slice(0, -1).map((_, i) => i >= to.length - 1 - below && i + offset >= 0 && Array.isArray(nodeAt(source, from.slice(0, i + offset + 1)))
    ? 'array' as const
    : 'object' as const)
  return shape.includes('array')
    ? shape
    : undefined
}

function withShape(shape: Shape | undefined): { readonly shape?: Shape } {
  return shape
    ? { shape }
    : {}
}

function leafAt(tree: MessageTree, path: readonly string[]): MessageLeaf | undefined {
  const node = nodeAt(tree, path)
  return isMessageLeaf(node)
    ? node
    : undefined
}

/** The first message a write would cross, or the node it would replace. */
function occupiedPath(tree: MessageTree, path: readonly string[]): readonly string[] | undefined {
  let node: MessageNode | undefined = tree
  for (let i = 0; i < path.length; i++) {
    if (isMessageLeaf(node))
      return path.slice(0, i)
    node = childOf(node, path[i]!)
    if (node === undefined)
      return undefined
  }
  return path
}

function* messagePaths(tree: MessageTree | readonly MessageNode[], prefix: readonly string[] = []): Generator<string[]> {
  for (const [name, child] of Object.entries(tree)) {
    const path = [...prefix, name]
    if (isMessageLeaf(child) || Object.keys(child).length === 0)
      yield path
    else
      yield* messagePaths(child, path)
  }
}

/** True for flat files (`{ "a.b": "x" }`), false for nested ones, undefined when it cannot tell. */
function isFlatTree(tree: MessageTree, separator: string): boolean | undefined {
  const entries = Object.entries(tree)
  if (entries.length === 0)
    return undefined
  if (entries.some(([, value]) => !isMessageLeaf(value)))
    return false
  return entries.some(([key]) => key.includes(separator))
    ? true
    : undefined
}

/** The longest key prefix a tree shares with `path`. */
function longestPrefix(tree: MessageTree | readonly MessageNode[], prefix: readonly string[], path: readonly string[], separator: KeySeparator): number {
  let best = 0
  for (const [segment, child] of Object.entries(tree)) {
    const next = [
      ...prefix,
      ...splitKeyPath(segment, separator),
    ]
    best = Math.max(best, commonPrefix(next, path))
    if (!isMessageLeaf(child))
      best = Math.max(best, longestPrefix(child, next, path, separator))
  }
  return best
}

function mirrorPath(path: string, from: LocaleCode, to: LocaleCode): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return path.replace(new RegExp(`(^|[/._-])${escaped}(?=$|[/._-])`, 'g'), `$1${to}`)
}

function importEdit(text: string, lines: readonly string[]): TextEdit | undefined {
  const missing = lines.filter(line => !text.includes(line.trim()))
  if (missing.length === 0)
    return undefined
  // A `---` frontmatter holds the server code of a component; a later `<script>` runs in the browser.
  const open = /^\s*---\r?\n/.exec(text)
  const frontmatter = open && /^---\s*$/m.test(text.slice(open[0].length))
    ? open
    : undefined
  const script = frontmatter ?? /<script\b[^>]*>\r?\n?/.exec(text)
  let at = 0
  if (script) {
    at = script.index + script[0].length
  }
  else {
    const last = [
      ...text.matchAll(/^import\s.*$/gm),
    ].at(-1)
    if (last)
      at = last.index + last[0].length + 1
  }
  return {
    range: { start: at, end: at },
    text: `${missing.join('\n')}\n`,
  }
}

class PlanBuilder {
  readonly work = new Map<string, Work>()
  readonly created = new Map<string, Target>()
  /** New files that a finder's `resolveKey` gave one key. */
  readonly keyFiles = new Map<string, Target>()
  /** Resources that are the file of a key deleted from them: removed once empty. */
  readonly keyFilesLeft = new Set<string>()
  readonly sourceEdits = new Map<string, TextEdit[]>()
  /** Usages keep their original ranges and the key and spelling from the preceding rename. */
  readonly directUsages = new Map<KeyString, Usage[]>()
  prefixUsages: Usage[] | undefined
  readonly sourceImports = new Map<string, Set<string>>()
  readonly decisions: Decision[] = []
  readonly placements: Placement[] = []
  readonly conflicts: RenameConflict[] = []
  readonly warnings: string[] = []
  readonly touched = new Set<KeyString>()
  readonly stateById: ReadonlyMap<string, ResourceState>
  readonly config: ResolvedConfig
  /** Source values set by this plan, for the source records of targets set after them. */
  readonly plannedSource = new Map<KeyString, MessageLeaf>()
  readonly reviewEdits: ReviewEdit[] = []
  draft: ReviewDraft | undefined

  constructor(readonly options: PlannerOptions, readonly state: PlannerState, readonly answers: Answers, readonly defaults: Answers = {}) {
    this.config = options.config
    this.stateById = new Map(state.resources.map(s => [s.resource.id, s]))
  }

  /** ---- Targets ---- */
  targetOf(s: ResourceState): Target {
    const format = this.options.registry.formatById(s.resource.format)
    if (!format)
      throw errors.X18N2001({ path: s.resource.path })
    return {
      id: s.resource.id,
      path: s.resource.path,
      locale: s.resource.locale,
      namespace: s.resource.namespace,
      keySeparator: s.resource.keySeparator,
      format,
      state: s,
    }
  }

  workFor(target: Target): Work {
    let entry = this.work.get(target.id)
    if (!entry) {
      entry = {
        target,
        tree: cloneTree(target.state?.rawTree ?? {}),
        ops: [],
        keyRenames: [],
        formatOnly: false,
      }
      this.work.set(target.id, entry)
    }
    return entry
  }

  writable(id: string): ResourceState {
    const s = this.stateById.get(id)!
    if (s.resource.readonly)
      throw errors.X18N4001({ path: s.resource.path })
    return s
  }

  keyId(key: KeyString): { namespace: string | undefined, path: string[] } {
    const id = splitKey(key, this.state.namespaced, this.config.keySeparator)
    return {
      namespace: id.namespace,
      path: [...id.path],
    }
  }

  separatorOf(target: { readonly keySeparator?: KeySeparator | undefined }): KeySeparator {
    return keySeparatorOf(target, this.config.keySeparator)
  }

  /**
   * Key path relative to a resource, or undefined when the key does not belong there.
   * A resource of literal keys (`keySeparator: false`) gets the whole rest of the key as one segment.
   */
  relativePath(key: KeyString, target: { readonly namespace: string | undefined, readonly keySeparator?: KeySeparator | undefined }): string[] | undefined {
    const { namespace, rest } = splitNamespace(key, this.state.namespaced)
    const literal = this.separatorOf(target) === false
    const joiner = keyJoiner(this.config.keySeparator)
    const split = (text: string): string[] => splitKeyPath(text, literal
      ? false
      : joiner)
    const fallback = this.config.namespace.default
    if (this.state.namespaced) {
      return (namespace ?? fallback) === (target.namespace ?? fallback)
        ? split(rest)
        : undefined
    }
    if (!target.namespace) {
      return rest === ''
        ? undefined
        : split(rest)
    }
    const prefix = target.namespace.split('.').join(joiner) + joiner
    if (rest.length <= prefix.length || !rest.startsWith(prefix))
      return undefined
    return split(rest.slice(prefix.length))
  }

  storedPathFor(entry: Work, relative: readonly string[]): string[] {
    const stored = this.options.toStored(entry.target, relative)
    const separator = this.separatorOf(entry.target)
    if (separator === false)
      return stored
    if (entry.target.format.flatKeys) {
      return [
        stored.join(separator),
      ]
    }
    // Transforms (Rails, Chrome) fix the nesting; otherwise follow the file's style.
    if (stored.length === relative.length)
      entry.flat ??= isFlatTree(entry.tree, separator)
    const flat = stored.length === relative.length && (entry.flat ?? (this.config.keyStyle === 'flat'))
    return flat
      ? [
          stored.join(separator),
        ]
      : stored
  }

  createTarget(key: KeyString, locale: LocaleCode): Target {
    const { resources, sourceLocale, namespaced } = this.state
    const fits = (s: ResourceState): boolean => this.relativePath(key, s.resource) !== undefined
    const source = this.options.message(key, sourceLocale)
    const sourceState = source && this.stateById.get(source.resource)
    // In prefix mode the namespace is the one of the source file holding the key (`lang/en/messages.php`).
    const namespace = namespaced
      ? this.keyId(key).namespace ?? this.config.namespace.default
      : sourceState?.resource.namespace
    const exists = (path: string): boolean => resources.some(r => r.resource.path === path)
    // Next to a resource of the key's namespace in another locale, else next to one of another namespace in this locale.
    const sibling = (r: ResourceState): boolean => r.resource.locale === locale && r.resource.namespace !== undefined && namespace !== undefined
    const model = (sourceState && fits(sourceState)
      ? sourceState
      : undefined)
    ?? resources.find(s => s.resource.locale === sourceLocale && fits(s)) ?? resources.find(fits) ?? resources.find(sibling)
    const resolved = this.options.resolveNew(locale, namespace, model?.resource)
    if (resolved && !exists(resolved)) {
      const format = this.options.registry.formatFor(resolved)
      if (format?.serialize) {
        const target: Target = {
          id: resolved,
          path: resolved,
          locale,
          namespace,
          keySeparator: model?.resource.keySeparator,
          format,
          state: undefined,
        }
        this.created.set(resolved, target)
        return target
      }
    }
    const format = model && this.options.registry.formatById(model.resource.format)
    let path = model && mirrorPath(model.resource.path, model.resource.locale, locale)
    if (model && path && namespace !== undefined && model.resource.namespace !== undefined && model.resource.namespace !== namespace)
      path = mirrorPath(path, model.resource.namespace, namespace)
    if (!model || !format?.serialize || model.resource.block || !path || exists(path))
      throw errors.X18N4005({ key, locale })
    const target: Target = {
      id: path,
      path,
      locale,
      namespace: namespace ?? model.resource.namespace,
      keySeparator: model.resource.keySeparator,
      format,
      state: undefined,
    }
    this.created.set(path, target)
    return target
  }

  /** The file a locale finder gives the key, created when it does not exist. */
  keyTarget(key: KeyString, locale: LocaleCode): Target | undefined {
    const file = this.options.resolveKey(key, locale)
    if (!file)
      return undefined
    const existing = this.state.resources.find(s => s.resource.path === file.path && !s.resource.block)
    if (existing) {
      if (existing.resource.locale !== locale || this.relativePath(key, existing.resource) === undefined)
        throw errors.X18N4005({ key, locale })
      return this.targetOf(existing)
    }
    const pending = this.keyFiles.get(file.path)
    if (pending)
      return pending
    const format = file.format === undefined
      ? this.options.registry.formatFor(file.path)
      : this.options.registry.formatById(file.format)
    if (!format?.serialize)
      throw errors.X18N4005({ key, locale })
    const target: Target = {
      id: file.path,
      path: file.path,
      locale,
      namespace: this.state.namespaced
        ? this.keyId(key).namespace ?? this.config.namespace.default
        : undefined,
      format,
      state: undefined,
    }
    this.keyFiles.set(file.path, target)
    return target
  }

  /** Placement: the key's own file, then the namespace's resource, then the longest shared prefix, then the first; a tie is a decision. */
  targetsFor(key: KeyString, locale: LocaleCode): Target[] {
    const own = this.keyTarget(key, locale)
    if (own)
      return [own]
    let inLocale = this.state.resources.filter(s => s.resource.locale === locale && this.relativePath(key, s.resource) !== undefined)
    // When the source locale keeps the key in a namespace file (`lang/en/messages.php`), mirror that file
    // instead of using a file without the namespace (`lang/de.json`).
    const source = this.options.message(key, this.state.sourceLocale)
    const sourceNamespace = source && this.stateById.get(source.resource)?.resource.namespace
    if (sourceNamespace !== undefined && !this.state.namespaced)
      inLocale = inLocale.filter(s => s.resource.namespace === sourceNamespace)
    if (inLocale.length === 0) {
      const pending = [
        ...this.created.values(),
      ].find(t => t.locale === locale && this.relativePath(key, t) !== undefined)
      return [pending ?? this.createTarget(key, locale)]
    }
    if (inLocale.length === 1) {
      return [
        this.targetOf(inLocale[0]!),
      ]
    }
    const path = this.keyId(key).path
    const scores = inLocale.map((s) => {
      const prefix = s.resource.namespace && !this.state.namespaced
        ? path.slice(0, s.resource.namespace.split('.').length)
        : []
      return {
        s,
        best: longestPrefix(s.tree, prefix, path, this.separatorOf(s.resource)),
      }
    })
    const top = Math.max(...scores.map(x => x.best))
    const winners = scores.filter(x => x.best === top)
    return (top === 0
      ? winners.slice(0, 1)
      : winners).map(w => this.targetOf(w.s))
  }

  pickTarget(key: KeyString, locale: LocaleCode): Target
  pickTarget(key: KeyString, locale: LocaleCode, check: (target: Target) => RenameConflict | undefined): Target | undefined
  pickTarget(key: KeyString, locale: LocaleCode, check?: (target: Target) => RenameConflict | undefined): Target | undefined {
    const targets = this.targetsFor(key, locale)
    const id = `target:${key}:${locale}`
    const answer = this.answers[id]
    const blocked: RenameConflict[] = []
    const safe = targets.filter((target) => {
      const conflict = check?.(target)
      if (conflict)
        blocked.push(conflict)
      return !conflict && !(check && target.state?.resource.readonly)
    })
    const refused = blocked.find(c => c.target.id === answer)
    if (refused || (!safe.length && blocked.length)) {
      this.conflicts.push(...refused
        ? [refused]
        : blocked)
      return undefined
    }
    const readOnly = check && targets.find(t => t.state?.resource.readonly && t.id === answer)
    if (readOnly || !safe.length)
      throw errors.X18N4001({ path: (readOnly || targets[0]!).path })
    const selected = safe.find(t => t.id === (answer ?? this.defaults[id])) ?? safe[0]!
    if (safe.length === 1 || safe.some(t => t.id === answer))
      return selected
    const decision = {
      id,
      message: `Which file gets "${key}" in ${locale}?`,
      options: safe.map(t => ({ id: t.id, label: t.id })),
      default: selected.id,
    }
    this.decisions.push(decision)
    const path = this.storedPathFor(this.workFor(selected), this.relativePath(key, selected)!)
    this.placements.push({ decision, target: selected, path })
    return selected
  }

  /** ---- Message ops ---- */
  pushOp(entry: Work, op: MessageOp): void {
    entry.keyRenames = undefined
    this.applyOps(entry, [op])
  }

  /** Applies ops to the entry's tree in place; drops `flat` when a top-level object appears or goes, or a top-level key goes. */
  applyOps(entry: Work, ops: readonly MessageOp[]): void {
    for (const op of ops) {
      entry.ops.push(op)
      const top = op.path[0]!
      const before = entry.tree[top]
      applyMessageOpsInPlace(entry.tree, [op])
      const after = entry.tree[top]
      const wasObject = before !== undefined && !isMessageLeaf(before)
      const isObject = after !== undefined && !isMessageLeaf(after)
      if (wasObject !== isObject || (before !== undefined && after === undefined))
        entry.flat = undefined
    }
  }

  /**
   * Returns the value the set replaced in `before`. Undefined when `replace` is false and the value would replace other keys
   * or a message on its path: the set is then skipped with a warning.
   */
  setValue(key: KeyString, locale: LocaleCode, value: MessageLeaf, replace = true): { readonly before: MessageLeaf | undefined } | undefined {
    const existing = this.options.message(key, locale)
    if (existing) {
      this.touched.add(key)
      const entry = this.workFor(this.targetOf(this.writable(existing.resource)))
      const before = leafAt(entry.tree, existing.storedPath)
      this.pushOp(entry, { type: 'set', path: existing.storedPath, value })
      return { before }
    }
    const target = this.pickTarget(key, locale)
    if (target.state)
      this.writable(target.state.resource.id)
    const fresh = !this.work.has(target.id)
    const entry = this.workFor(target)
    // A skipped set leaves the file as it is: an entry nothing was planned in would still re-write it, and sort it.
    const skip = (warning: string): undefined => {
      this.warnings.push(warning)
      if (fresh)
        this.work.delete(target.id)
      return undefined
    }
    const stored = this.storedPathFor(entry, this.relativePath(key, target)!)
    const occupied = nodeAt(entry.tree, stored)
    const parent = occupied !== undefined && !isMessageLeaf(occupied)
    if (!replace) {
      const leaf = stored.slice(0, -1).findIndex((_, i) => {
        const node = nodeAt(entry.tree, stored.slice(0, i + 1))
        return node !== undefined && isMessageLeaf(node)
      })
      if (leaf !== -1) {
        const message = stored.slice(0, leaf + 1).join(keyJoiner(this.separatorOf(target)))
        return skip(`"${key}" is not added: "${message}" is a message in ${target.path}, and adding "${key}" would replace it.`)
      }
      if (parent)
        return skip(`"${key}" is not added: it is a parent of other keys in ${target.path}, and adding it would replace them.`)
    }
    else if (parent) {
      this.warnings.push(`"${key}" is a parent of other keys in ${target.path}; they are replaced.`)
    }
    const shape = this.shapeFromSource(key, stored.length)
    const conflict = arrayConflict(entry.tree, stored, shape)
    if (conflict === 'gap')
      return skip(`"${key}" is not added: it would leave a gap in an array in ${target.path}. An item is added right after the last one.`)
    if (conflict === 'name')
      return skip(`"${key}" is not added: it would replace an array in ${target.path}, as a name that is not an index cannot be an item.`)
    this.touched.add(key)
    this.pushOp(entry, {
      type: 'set',
      path: stored,
      value,
      ...withShape(shape),
    })
    return {
      before: isMessageLeaf(occupied)
        ? occupied
        : undefined,
    }
  }

  messageWork(m: Message): Work {
    const entry = this.work.get(m.resource)
    if (entry && !entry.target.state)
      return entry
    return this.workFor(this.targetOf(this.writable(m.resource)))
  }

  /** A parent that is new in a locale is built like the one the source locale has: an array there is an array here. */
  private shapeFromSource(key: KeyString, length: number): Shape | undefined {
    const source = this.options.message(key, this.state.sourceLocale) ?? this.sourceItem(key)
    const state = source && this.state.resources.find(s => s.resource.id === source.resource)
    return state && source.storedPath.length === length
      ? shapeOf(state.rawTree, source.storedPath)
      : undefined
  }

  /**
   * The source message of the first item of the array the key names. The source has no message for the key itself when
   * an item is added past the end or under a name that is not an index, and the first item still says the parent is an
   * array, so the gap and the name are refused instead of building an object.
   */
  private sourceItem(key: KeyString): Message | undefined {
    const { namespace, path } = splitKey(key, this.state.namespaced, this.config.keySeparator)
    if (path.length === 0 || path.at(-1) === '0')
      return undefined
    const first = joinKey(namespace, [
      ...path.slice(0, -1),
      '0',
    ], this.config.keySeparator)
    return this.options.message(first, this.state.sourceLocale)
  }

  /**
   * True when a call reads the item of the array at `path` with that index. The item is empty, so a caller that reads it
   * is waiting for the translation: cutting the array off there would delete a key it uses.
   */
  private readAt(m: Message, path: readonly string[], index: number): boolean {
    const { namespace, path: keyPath } = splitKey(m.key, this.state.namespaced, this.config.keySeparator)
    // A resource transform can add segments to the stored path (`{ locale: { ... } }`), so the two lengths differ.
    const segments = path.length - 1 - (m.storedPath.length - keyPath.length)
    if (segments < 0)
      return false
    const key = joinKey(namespace, [
      ...keyPath.slice(0, segments),
      String(index),
    ], this.config.keySeparator)
    return this.options.usageMatches({ key }).length > 0
  }

  deleteMessage(m: Message): void {
    const entry = this.messageWork(m)
    if (leafAt(entry.tree, m.storedPath) === undefined)
      return
    if (!entry.target.state?.resource.block && this.options.resolveKey(m.key, m.locale)?.path === entry.target.path)
      this.keyFilesLeft.add(m.resource)
    // Delete the highest ancestor left empty, so formats that drop one property leave no `{}`.
    // An array is left empty when every other item is empty already: deleting the last message of it removes it.
    let path = [...m.storedPath]
    while (path.length > 1) {
      const parent = nodeAt(entry.tree, path.slice(0, -1))
      if (parent === undefined || isMessageLeaf(parent))
        break
      // An empty item a call reads still holds a place: cutting the array off there would delete a used key.
      const alone = Array.isArray(parent)
        ? parent.every((item, index) => String(index) === path.at(-1) || (isEmptyNode(item) && !this.readAt(m, path, index)))
        : Object.keys(parent).length <= 1
      if (!alone)
        break
      path = path.slice(0, -1)
    }
    // Cutting an array off repeats the run of empty items back from the item, and one of them can be a key a call
    // reads: empty the item instead, so every used key keeps its place.
    const parent = nodeAt(entry.tree, path.slice(0, -1))
    if (Array.isArray(parent)) {
      const index = Number(path.at(-1))
      const empty = parent.map(isEmptyNode)
      // The cut reaches back over every empty item next to the one deleted, so the used key can sit before it.
      let from = index
      while (from > 0 && (empty[from - 1] || from - 1 === index))
        from--
      if (parent.some((item, i) => i >= from && isEmptyNode(item) && this.readAt(m, path, i))) {
        this.pushOp(entry, { type: 'set', path, value: '' })
        return
      }
    }
    this.pushOp(entry, { type: 'delete', path })
  }

  /**
   * Renames a parent object in place where only its last segment changes, so the subtree keeps its
   * position and layout. Returns the resources it handled.
   */
  renameNode(from: KeyString, to: KeyString, routed: ReadonlySet<string>): Set<string> {
    const handled = new Set<string>()
    for (const s of this.state.resources) {
      if (routed.has(s.resource.id))
        continue
      const relativeFrom = this.relativePath(from, s.resource)
      const relativeTo = this.relativePath(to, s.resource)
      if (!relativeFrom || !relativeTo || s.resource.readonly || !this.options.registry.formatById(s.resource.format)?.edit)
        continue
      const stored = s.toStored(relativeFrom)
      const next = s.toStored(relativeTo)
      const tree = this.work.get(s.resource.id)?.tree ?? s.rawTree
      const node = nodeAt(tree, stored)
      const range = s.ranges.get(pathId(stored))
      const last = next.at(-1)!
      const sameParent = next.length === stored.length && next.slice(0, -1).every((segment, i) => segment === stored[i])
      // An item of an array is moved, not renamed in place: its range is its value.
      if (node === undefined || isMessageLeaf(node) || !range || !sameParent || !safeSegment.test(last) || nodeAt(tree, next) !== undefined || Array.isArray(nodeAt(tree, stored.slice(0, -1))))
        continue
      const entry = this.workFor(this.targetOf(s))
      if (entry.ops.some(op => overlappingPaths(op.path, stored)))
        entry.keyRenames = undefined
      entry.keyRenames?.push({
        range: { start: range.key.start + s.offset, end: range.key.end + s.offset },
        text: last,
      })
      const leaves = [
        ...walkLeaves(node, stored),
      ]
      this.applyOps(entry, [
        { type: 'delete', path: stored },
        ...leaves.map((leaf) => {
          const tail = leaf.path.slice(stored.length)
          // The node keeps its shape under the new name, and so does everything in it.
          const inner = shapeOf({ [last]: node }, [last, ...tail])
          return {
            type: 'set' as const,
            path: [
              ...next,
              ...tail,
            ],
            value: leaf.value,
            ...withShape(inner && [
              ...next.slice(0, -1).map(() => 'object' as const),
              ...inner,
            ]),
          }
        }),
      ])
      this.movePlacements(s.resource.id, stored, entry.target, next)
      handled.add(s.resource.id)
    }
    return handled
  }

  moveKey(from: KeyString, to: KeyString, messages: MessagesByLocale, renamed: ReadonlySet<string>, detached: boolean, root: KeyString): void {
    this.touched.add(from)
    this.touched.add(to)
    for (const list of messages.values()) {
      // Copies going to one resource share its first chosen stored path, including in mixed-style resources.
      const copies = new Map<string, readonly string[]>()
      // The winning copy (`list[0]`) moves last, so where copies meet in one place its value is kept.
      for (const m of [...list].reverse()) {
        if (renamed.has(m.resource))
          continue
        const replaced = this.moveMessage(m, to, copies, detached, root)
        if (replaced !== undefined && replaced !== m.value) {
          const path = this.stateById.get(m.resource)?.resource.path ?? m.resource
          this.warnings.push(`Copies of "${from}" in ${m.locale} have different values; "${to}" keeps the one from ${path}.`)
        }
      }
    }
  }

  /** A later rename can move the message that an unanswered file choice placed. */
  movePlacements(source: string, from: readonly string[], target: Target, to: readonly string[]): void {
    for (const placement of this.placements) {
      if (placement.target.id === source && commonPrefix(placement.path, from) === from.length) {
        placement.target = target
        placement.path = [
          ...to,
          ...placement.path.slice(from.length),
        ]
      }
    }
  }

  /** The stored path controls whether two messages can coexist, including in a resource of literal keys. */
  renameConflict(key: KeyString, target: Target, path: readonly string[], copies: ReadonlyMap<string, readonly string[]>): RenameConflict | undefined {
    const entry = this.workFor(target)
    const occupied = occupiedPath(entry.tree, path)
    const previous = copies.get(target.id)
    if (!occupied || (previous && pathId(previous) === pathId(path) && leafAt(entry.tree, path) !== undefined))
      return undefined
    const logical = this.options.readTree(target, entry.tree)
    for (const segments of messagePaths(logical)) {
      const stored = this.options.toStored(target, segments)
      if (commonPrefix(occupied, stored) !== occupied.length)
        continue
      const id = this.options.keyIdFor(target, segments)
      return {
        key,
        blocker: joinKey(id.namespace, id.path, this.config.keySeparator),
        target,
        path: occupied,
      }
    }
    return {
      key,
      blocker: occupied.join(keyJoiner(this.separatorOf(target))),
      target,
      path: occupied,
    }
  }

  moveMessage(m: Message, to: KeyString, copies: Map<string, readonly string[]>, detached: boolean, root: KeyString): MessageLeaf | undefined {
    const entry = this.messageWork(m)
    const { target } = entry
    const { value } = m
    const below = Math.max(0, this.keyId(m.key).path.length - this.keyId(root).path.length)
    const shapeFor = (path: readonly string[]): Shape | undefined => movedShape(target.state?.rawTree ?? entry.tree, m.storedPath, path, below)
    const relative = this.relativePath(to, target)
    const own = this.options.resolveKey(to, m.locale)
    if (!relative || (own && own.path !== target.path)) {
      if (!detached)
        this.deleteMessage(m)
      const pathFor = (target: Target): readonly string[] => copies.get(target.id) ?? this.storedPathFor(this.workFor(target), this.relativePath(to, target)!)
      const target = this.pickTarget(to, m.locale, t => this.renameConflict(to, t, pathFor(t), copies))
      if (!target)
        return undefined
      if (target.state)
        this.writable(target.id)
      const dest = this.workFor(target)
      const path = pathFor(target)
      const shape = shapeFor(path)
      const invalid = arrayConflict(dest.tree, path, shape)
      if (invalid)
        throw errors.X18N4008({ reason: `"${to}" cannot be added to the array in ${target.path}.` })
      const before = leafAt(dest.tree, path)
      this.pushOp(dest, { type: 'set', path, value, ...withShape(shape) })
      copies.set(target.id, path)
      this.movePlacements(m.resource, m.storedPath, target, path)
      return before
    }
    const separator = this.separatorOf(target)
    const flat = separator !== false && m.storedPath.length === 1 && m.storedPath[0]!.includes(separator)
    const previous = copies.get(target.id)
    const next = previous ?? (flat
      ? [
          relative.join(separator),
        ]
      : this.options.toStored(target, relative))
    const sameParent = next.length === m.storedPath.length && next.slice(0, -1).every((segment, i) => segment === m.storedPath[i])
    const last = next.at(-1)!
    // An item of an array has no key text: its range is the value, so it is moved, not renamed in place.
    const item = Array.isArray(nodeAt(entry.tree, m.storedPath.slice(0, -1)))
    if (!detached && !item && sameParent && (flat ? safeFlat : safeSegment).test(last)) {
      const conflict = this.renameConflict(to, entry.target, next, copies)
      if (conflict) {
        this.conflicts.push(conflict)
        return undefined
      }
      const replaced = leafAt(entry.tree, next)
      if (replaced !== undefined || !m.range)
        entry.keyRenames = undefined
      if (m.range)
        entry.keyRenames?.push({ range: m.range.key, text: last })
      this.applyOps(entry, [
        { type: 'delete', path: m.storedPath },
        { type: 'set', path: next, value },
      ])
      copies.set(target.id, next)
      this.movePlacements(m.resource, m.storedPath, target, next)
      return replaced
    }
    const path = previous ?? (flat
      ? next
      : this.storedPathFor(entry, relative))
    const shape = shapeFor(path)
    if (!detached)
      this.deleteMessage(m)
    // Checked after the delete, which may cut the array: an item goes right after the last one that is left.
    const invalid = arrayConflict(entry.tree, path, shape)
    if (invalid) {
      throw errors.X18N4008({ reason: `"${to}" cannot be added in ${m.locale}: it would ${invalid === 'gap'
        ? 'leave a gap in'
        : 'replace'} an array. An item is added right after the last one.` })
    }
    const conflict = this.renameConflict(to, entry.target, path, copies)
    if (conflict) {
      this.conflicts.push(conflict)
      return undefined
    }
    const replaced = leafAt(entry.tree, path)
    this.pushOp(entry, { type: 'set', path, value, ...withShape(shape) })
    copies.set(target.id, path)
    this.movePlacements(m.resource, m.storedPath, target, path)
    return replaced
  }

  // ---- Usages ----

  /** The raw text a usage needs to refer to `next`, given its scope. */
  rawFor(usage: Usage, next: KeyString): string | undefined {
    // A relative key (Rails `t('.title')`) stays relative when the new key keeps its scope.
    if (usage.raw.startsWith('.') && usage.key?.endsWith(usage.raw)) {
      const scope = usage.key.slice(0, usage.key.length - usage.raw.length)
      if (next.startsWith(`${scope}.`))
        return next.slice(scope.length)
    }
    const { namespace, rest: text } = splitNamespace(next, this.state.namespaced)
    let rest = text
    const separator = this.config.namespace.separator
    const explicit = this.state.namespaced && separator !== false && usage.raw.indexOf(separator) > 0
    if (usage.scopePrefix && !explicit) {
      const prefix = usage.scopePrefix + keyJoiner(this.config.keySeparator)
      if (!rest.startsWith(prefix))
        return undefined
      rest = rest.slice(prefix.length)
    }
    if (!this.state.namespaced)
      return rest
    if (explicit || namespace !== (usage.scopeNamespace ?? this.config.namespace.default)) {
      // Without a separator in code, a key of another namespace cannot be written.
      return separator === false
        ? undefined
        : `${namespace}${separator}${rest}`
    }
    return rest
  }

  editSource(path: string, edit: TextEdit, previousText?: string): boolean {
    const list = this.sourceEdits.get(path) ?? []
    this.sourceEdits.set(path, list)
    const index = list.findIndex(e => e.range.start === edit.range.start && e.range.end === edit.range.end)
    if (index === -1)
      list.push(edit)
    else if (list[index]!.text === previousText)
      list[index] = edit
    else
      return false
    return true
  }

  usagesAt(key: KeyString): Usage[] {
    let usages = this.directUsages.get(key)
    if (!usages) {
      usages = this.options.usageMatches({ key }).filter(match => !match.possible && match.usage.key === key).map(match => match.usage)
      this.directUsages.set(key, usages)
    }
    return usages
  }

  rewriteUsages(moves: readonly { readonly from: KeyString, readonly to: KeyString }[]): void {
    const moved: (Usage & { readonly key: KeyString })[] = []
    for (const { from, to } of moves) {
      const kept: Usage[] = []
      for (const usage of this.usagesAt(from)) {
        const raw = this.rawFor(usage, to)
        if (raw === undefined) {
          this.warnings.push(`${usage.path}: usage of "${from}" is under the key prefix "${usage.scopePrefix}" and was not updated.`)
        }
        else if (this.editSource(usage.path, { range: usage.range, text: raw }, usage.raw)) {
          moved.push({ ...usage, key: to, raw })
          continue
        }
        kept.push(usage)
      }
      this.directUsages.set(from, kept)
    }
    // A subtree moves as one operation. Its new keys are visible to the next rename.
    for (const usage of moved)
      this.usagesAt(usage.key).push(usage)
  }

  /** A call that takes a whole subtree (`tm('home.list')`) names a node, not a message, so it is not found by the keys of the messages. */
  rewriteSubtreeUsages(from: KeyString, to: KeyString): void {
    for (const { usage, possible } of this.options.usageMatches({ prefix: from })) {
      if (possible || !usage.subtree || usage.key === undefined || usage.key === from)
        continue
      const raw = this.rawFor(usage, replaceKeyPrefix(usage.key, from, to))
      if (raw === undefined)
        this.warnings.push(`${usage.path}: usage of "${usage.key}" is under the key prefix "${usage.scopePrefix}" and was not updated.`)
      else
        this.editSource(usage.path, { range: usage.range, text: raw })
    }
  }

  /** Rewrites the static part of prefix usages under `from`, and warns about the ones it cannot follow. */
  rewritePrefixUsages(from: KeyString, to: KeyString, keys: readonly KeyString[]): void {
    this.prefixUsages ??= this.options.usageMatches({}).filter(match => match.usage.dynamic === 'prefix').map(match => match.usage)
    for (const [index, usage] of this.prefixUsages.entries()) {
      const prefix = usage.key
      if (prefix === undefined)
        continue
      // A partial segment can match a moved key such as a derived plural. Other siblings keep their prefix.
      const moved = isKeyUnder(prefix, from, this.config.keySeparator)
        || (prefix.startsWith(from) && keys.some(key => key.startsWith(prefix)))
      if (!moved && !from.startsWith(prefix))
        continue
      const key = moved
        ? to + prefix.slice(from.length)
        : undefined
      const raw = key === undefined
        ? undefined
        : this.rawFor(usage, key)
      if (raw === undefined)
        this.warnings.push(`${usage.path}: dynamic usage "${usage.raw}" may refer to renamed keys and was not updated.`)
      else if (this.editSource(usage.path, { range: usage.range, text: raw }, usage.raw))
        this.prefixUsages[index] = { ...usage, key, raw }
    }
  }

  /** ---- Ops ---- */
  /** Logical trees in lookup order, including the effects of preceding operations. */
  * resourceTrees(changedOnly: boolean): Generator<{ target: ResourceLocation, tree: MessageTree, work?: Work }> {
    for (const s of this.state.resources) {
      const work = this.work.get(s.resource.id)
      if (work?.ops.length) {
        yield {
          target: s.resource,
          tree: this.options.readTree(work.target, work.tree),
          work,
        }
      }
      else if (!changedOnly) {
        yield { target: s.resource, tree: s.tree }
      }
    }
    for (const work of this.work.values()) {
      if (!work.target.state && work.ops.length) {
        yield {
          target: work.target,
          tree: this.options.readTree(work.target, work.tree),
          work,
        }
      }
    }
  }

  /** A later rename can move a message created, moved or changed by an earlier operation. */
  currentMessages(from: KeyString): Map<KeyString, Map<LocaleCode, Message[]>> | undefined {
    if (![
      ...this.work.values(),
    ].some(entry => entry.ops.length)) {
      return undefined
    }
    const result = new Map<KeyString, Map<LocaleCode, Message[]>>()
    for (const { target, tree, work } of this.resourceTrees(false)) {
      for (const { path, value } of walkLeaves(tree)) {
        const id = this.options.keyIdFor(target, path)
        const key = joinKey(id.namespace, id.path, this.config.keySeparator)
        if (!isKeyUnder(key, from, this.config.keySeparator) && !this.options.basesOf(key).includes(from))
          continue
        const storedPath = this.options.toStored(target, path)
        const original = this.options.messages(key)?.get(target.locale)?.find(m => m.resource === target.id && pathId(m.storedPath) === pathId(storedPath))
        const range = work?.ops.some(op => overlappingPaths(op.path, storedPath))
          ? undefined
          : original?.range
        const byLocale = result.get(key) ?? new Map<LocaleCode, Message[]>()
        const list = byLocale.get(target.locale) ?? []
        list.push({
          key,
          locale: target.locale,
          value,
          resource: target.id,
          storedPath,
          range,
        })
        byLocale.set(target.locale, list)
        result.set(key, byLocale)
      }
    }
    return result
  }

  /** Exact destinations and their descendants are reserved across all locales and resources. */
  checkDestinations(destinations: Set<KeyString>): void {
    const indexed = [...destinations].some(key => this.options.messages(key) || this.options.parents().has(key))
    for (const { target, tree } of this.resourceTrees(!indexed)) {
      for (const segments of messagePaths(tree)) {
        const { namespace, path } = this.options.keyIdFor(target, segments)
        const blocker = joinKey(namespace, path, this.config.keySeparator)
        for (let length = path.length; length > 0; length--) {
          const key = joinKey(namespace, path.slice(0, length), this.config.keySeparator)
          if (destinations.has(key))
            this.conflicts.push({ key, blocker, target })
        }
      }
    }
  }

  reportConflicts(destination: KeyString): void {
    if (!this.conflicts.length)
      return
    const key = this.conflicts.every(c => c.key === this.conflicts[0]!.key)
      ? this.conflicts[0]!.key
      : destination
    const blockers = [
      ...new Set(this.conflicts.map(c => c.blocker)),
    ]
    throw errors.X18N4002({
      key,
      files: [
        ...new Set(this.conflicts.map(c => c.target.path)),
      ],
      ...!(blockers.length === 1 && blockers[0] === key) && { blockers },
    })
  }

  rename(op: Extract<EditOp, { type: 'rename' | 'rename-prefix' }>): void {
    if (op.from === op.to)
      return
    const current = this.currentMessages(op.from)
    const messages = (key: KeyString): MessagesByLocale | undefined => current
      ? current.get(key)
      : this.options.messages(key)
    const all = current
      ? [
          ...current.keys(),
        ]
      : this.options.allKeys()
    const isLeaf = messages(op.from) !== undefined
    const under = all.filter(key => isKeyUnder(key, op.from, this.config.keySeparator))
    // Derived keys (`item_one`) move with their base key (`item`).
    const derived = all.filter(key => this.options.basesOf(key).includes(op.from))
    let keys: KeyString[]
    if (op.type === 'rename-prefix') {
      keys = under
    }
    else if (isLeaf) {
      keys = [op.from, ...derived]
    }
    else {
      keys = under.length > 0
        ? under
        : derived
    }
    if (keys.length === 0)
      throw errors.X18N4006({ key: op.from })
    const moves = keys.map(from => ({
      from,
      to: replaceKeyPrefix(from, op.from, op.to),
      messages: messages(from)!,
    }))
    this.checkDestinations(new Set(moves.map(move => move.to)))
    // Detach the source subtree first when one of its messages occupies the path another needs.
    const detached = moves.length > 1 && isKeyUnder(op.to, op.from, this.config.keySeparator)
    const routed = new Set<string>()
    for (const move of moves) {
      for (const list of move.messages.values()) {
        if (detached) {
          list.forEach(m => this.deleteMessage(m))
        }
        else if (!isLeaf && list.some(m => !this.movesWithNode(m, op.from, op.to, move.to))) {
          // Copies can meet in a new file. Move them in lookup order through the finder.
          list.forEach(m => routed.add(m.resource))
        }
      }
    }
    const renamed = detached || keys.includes(op.from)
      ? new Set<string>()
      : this.renameNode(op.from, op.to, routed)
    for (const { from, to, messages } of moves) {
      this.moveKey(from, to, messages, renamed, detached, op.from)
      this.reviewDraft()?.move(from, to)
    }
    this.reportConflicts(op.to)
    if (op.usages === false)
      return
    this.rewriteUsages(keys.includes(op.from)
      ? moves
      : [...moves, op])
    this.rewritePrefixUsages(op.from, op.to, keys)
    this.rewriteSubtreeUsages(op.from, op.to)
  }

  /** A single property rename can only move children that share its stored path and stay in that file. */
  movesWithNode(m: Message, from: KeyString, to: KeyString, destination: KeyString): boolean {
    const target = this.work.get(m.resource)?.target ?? this.stateById.get(m.resource)!.resource
    const own = this.options.resolveKey(destination, m.locale)
    const source = this.relativePath(from, target)
    const group = this.relativePath(to, target)
    const child = this.relativePath(destination, target)
    if (!source || !group || !child || (own && own.path !== target.path))
      return false
    const prefix = this.options.toStored(target, source)
    if (commonPrefix(m.storedPath, prefix) !== prefix.length)
      return false
    const next = [
      ...this.options.toStored(target, group),
      ...m.storedPath.slice(prefix.length),
    ]
    return pathId(next) === pathId(this.options.toStored(target, child))
  }

  delete(op: Extract<EditOp, { type: 'delete' }>): void {
    const keys = this.options.messages(op.key)
      ? [op.key]
      : this.options.allKeys().filter(key => isKeyUnder(key, op.key, this.config.keySeparator))
    if (keys.length === 0)
      throw errors.X18N4006({ key: op.key })
    for (const key of keys) {
      this.touched.add(key)
      this.reviewDraft()?.remove(key, op.locales ?? 'all')
      for (const [locale, list] of this.options.messages(key) ?? []) {
        if (op.locales === undefined || op.locales === 'all' || op.locales.includes(locale))
          list.forEach(m => this.deleteMessage(m))
      }
      const used = this.options.usageMatches({ key }).filter(match => !match.possible).length
      if (used > 0) {
        this.warnings.push(`"${key}" still has ${used} usage${used === 1
          ? ''
          : 's'}.`)
      }
    }
  }

  extract(items: readonly ExtractItem[]): void {
    for (const item of items) {
      if (!this.options.message(item.key, this.state.sourceLocale))
        this.setValue(item.key, this.state.sourceLocale, item.value)
      this.editSource(item.path, { range: item.range, text: item.replacement })
      if (item.imports?.length) {
        const set = this.sourceImports.get(item.path) ?? new Set()
        this.sourceImports.set(item.path, set)
        item.imports.forEach(line => set.add(line))
      }
    }
  }

  // ---- Reviews ----

  /** The review draft, or undefined when reviews are off. */
  reviewDraft(): ReviewDraft | undefined {
    const reviews = this.state.reviews
    if (reviews)
      this.draft ??= new ReviewDraft(reviews.data)
    return this.draft
  }

  requireReviews(): ReviewDraft {
    const draft = this.reviewDraft()
    if (!draft)
      throw errors.X18N5003({ reason: this.state.reviewProblem ?? 'reviews are off' })
    return draft
  }

  /** Records the source value a target was written against, once the project keeps a review file. */
  recordSource(key: KeyString, locale: LocaleCode, force = false): void {
    if (locale === this.state.sourceLocale || (!force && this.state.reviews?.text === undefined))
      return
    const source = this.plannedSource.has(key)
      ? this.plannedSource.get(key)
      : this.options.message(key, this.state.sourceLocale)?.value
    if (source !== undefined)
      this.reviewDraft()?.record(key, locale, sourceHash(source))
  }

  review(op: Extract<EditOp, { type: 'review' }>): void {
    const draft = this.requireReviews()
    if (!this.options.messages(op.key))
      throw errors.X18N4006({ key: op.key })
    if (!this.state.locales.includes(op.locale))
      throw errors.X18N4008({ reason: `unknown locale "${op.locale}"` })
    if (op.review === 'suggestion' && op.suggestion === undefined)
      throw errors.X18N4008({ reason: 'a suggestion needs a value' })
    const current = this.options.message(op.key, op.locale)?.value
    this.touched.add(op.key)
    draft.add(op.key, op.locale, {
      id: op.id!, // filled in by `plan`
      type: op.review,
      ...op.author && { author: op.author },
      time: op.time!,
      ...op.text !== undefined && { text: op.text },
      ...op.review === 'suggestion' && { suggestion: op.suggestion },
      ...op.review === 'approve' && current !== undefined && {
        value: valueText(current),
      },
    })
    this.reviewEdited(draft, op.review, op.id!)
  }

  reviewEdited(draft: ReviewDraft, type: ReviewEdit['type'], id: string): void {
    const { key, locale, comment } = findReview(draft.data, id)!
    this.reviewEdits.push({
      type,
      key,
      locale,
      comment,
      comments: draft.data.threads[key]![locale]!,
    })
  }

  applySuggestion(id: string): void {
    const draft = this.requireReviews()
    const found = findReview(draft.data, id)
    if (!found)
      throw errors.X18N5004({ id })
    const { key, locale, comment } = found
    if (comment.type !== 'suggestion' || comment.suggestion === undefined || comment.resolved)
      throw errors.X18N5005({ id })
    this.setValue(key, locale, comment.suggestion)
    this.recordSource(key, locale, true)
    draft.resolve(id)
    this.reviewEdited(draft, 'apply-suggestion', id)
  }

  resolveReview(id: string): void {
    const draft = this.requireReviews()
    const found = findReview(draft.data, id)
    if (!found)
      throw errors.X18N5004({ id })
    this.touched.add(found.key)
    draft.resolve(id)
    this.reviewEdited(draft, 'resolve-review', id)
  }

  markFresh(op: Extract<EditOp, { type: 'mark-fresh' }>): void {
    this.requireReviews()
    if (this.options.message(op.key, this.state.sourceLocale) === undefined)
      throw errors.X18N4006({ key: op.key })
    const locales = op.locales ?? this.state.locales.filter(locale => this.options.message(op.key, locale) !== undefined)
    this.touched.add(op.key)
    for (const locale of locales)
      this.recordSource(op.key, locale, true)
  }

  set(op: Extract<EditOp, { type: 'set' }>): void {
    const replace = op.replace !== false
    if (!this.setValue(op.key, op.locale, op.value, replace))
      return
    if (op.locale === this.state.sourceLocale)
      this.plannedSource.set(op.key, op.value)
    else if (op.value !== '')
      this.recordSource(op.key, op.locale, op.machine !== undefined)
    if (op.machine && op.locale !== this.state.sourceLocale) {
      // Machine output is recorded wherever reviews are on, creating the review file: it is the only mark a format without states keeps.
      this.reviewDraft()?.recordMachine(op.key, op.locale, {
        translator: op.machine.translator,
        ...op.machine.model !== undefined && { model: op.machine.model },
        ...op.machine.prompt !== undefined && { prompt: op.machine.prompt },
        time: op.machine.time!, // filled in by `plan`
        value: valueHash(op.value),
      })
    }
    if (!this.config.write.keepFilled)
      return
    for (const locale of this.state.locales) {
      if (locale !== op.locale && !this.state.fallbacks[locale] && !this.options.message(op.key, locale))
        this.setValue(op.key, locale, '', replace)
    }
  }

  run(ops: readonly EditOp[]): void {
    for (const op of ops) {
      switch (op.type) {
        case 'set':
          this.set(op)
          break
        case 'delete':
          this.delete(op)
          break
        case 'rename':
        case 'rename-prefix':
          this.rename(op)
          break
        case 'extract':
          this.extract(op.items)
          break
        case 'format':
          for (const s of this.state.resources) {
            if ((!op.paths || op.paths.includes(s.resource.path)) && !s.resource.readonly && !s.error)
              this.workFor(this.targetOf(s)).formatOnly = true
          }
          break
        case 'review':
          this.review(op)
          break
        case 'resolve-review':
          this.resolveReview(op.id)
          break
        case 'apply-suggestion':
          this.applySuggestion(op.id)
          break
        case 'mark-fresh':
          this.markFresh(op)
          break
      }
    }
  }

  /** ---- Changes ---- */
  compare(): (a: string, b: string) => number {
    return this.config.write.sort === 'locale'
      ? (a, b) => a.localeCompare(b)
      : (a, b) => (a < b
          ? -1
          : a > b
            ? 1
            : 0)
  }

  /** The new content of one existing resource. */
  nextContent(entry: Work, s: ResourceState): string {
    const { target } = entry
    const ctx = {
      path: target.path,
      locale: target.locale,
      namespace: target.namespace,
      indent: this.config.write.indent,
    }
    const sort = this.config.write.sort !== false
    const edit = target.format.edit
    if (entry.formatOnly || sort || !edit) {
      if (!target.format.serialize)
        throw errors.X18N4001({ path: target.path })
      if (!entry.formatOnly && !edit)
        this.warnings.push(`${target.path} was re-written in full (the ${target.format.id} format cannot edit in place); formatting was reset.`)
      return target.format.serialize(sort || entry.formatOnly
        ? sortTree(entry.tree, sort
            ? this.compare()
            : () => 0)
        : entry.tree, ctx)
    }
    const local = (e: TextEdit): TextEdit => ({
      range: { start: e.range.start - s.offset, end: e.range.end - s.offset },
      text: e.text,
    })
    if (entry.keyRenames)
      return applyTextEdits(s.content, entry.keyRenames.map(local))
    return applyTextEdits(s.content, edit(s.content, entry.ops, ctx))
  }

  changes(): { changes: FileChange[], texts: Map<string, string | undefined> } {
    const changes: FileChange[] = []
    const texts = new Map<string, string | undefined>()
    const resourceEdits = new Map<string, TextEdit[]>()
    for (const entry of this.work.values()) {
      if (!entry.ops.length && !entry.formatOnly)
        continue
      const { target } = entry
      const s = target.state
      if (this.keyFilesLeft.has(target.id) && Object.keys(entry.tree).length === 0) {
        if (s) {
          changes.push({ type: 'delete', path: target.path })
          texts.set(target.path, this.state.fileTexts.get(target.path))
        }
        continue
      }
      if (!s) {
        const ctx = {
          path: target.path,
          locale: target.locale,
          namespace: target.namespace,
          indent: this.config.write.indent,
        }
        const tree = this.config.write.sort === false
          ? entry.tree
          : sortTree(entry.tree, this.compare())
        changes.push({
          type: 'create',
          path: target.path,
          content: target.format.serialize!(tree, ctx),
        })
        texts.set(target.path, undefined)
        continue
      }
      const edits = diffText(s.content, this.nextContent(entry, s))
        .map(e => ({
          range: { start: e.range.start + s.offset, end: e.range.end + s.offset },
          text: e.text,
        }))
      if (edits.length === 0)
        continue
      const list = resourceEdits.get(target.path) ?? []
      resourceEdits.set(target.path, list)
      list.push(...edits)
    }
    // The resource and the calls can share a file. All ranges refer to its original text.
    for (const [path, edits] of this.sourceEdits) {
      const text = this.options.text(path)
      const imports = this.sourceImports.get(path)
      const extra = imports && text !== undefined
        ? importEdit(text, [...imports])
        : undefined
      const list = resourceEdits.get(path) ?? []
      list.push(...edits)
      if (extra)
        list.push(extra)
      resourceEdits.set(path, list)
    }
    for (const [path, edits] of resourceEdits) {
      edits.sort((a, b) => a.range.start - b.range.start)
      changes.push({ type: 'edit', path, edits })
      texts.set(path, this.options.text(path))
    }
    this.reviewWrites(changes, texts)
    const review = this.reviewChange()
    if (review) {
      changes.push(review)
      texts.set(review.path, this.state.reviews?.text)
    }
    return { changes, texts }
  }

  /** Runs the `reviewEdit` hooks and puts their writes into the changes. */
  reviewWrites(changes: FileChange[], texts: Map<string, string | undefined>): void {
    const hooks = this.options.registry.plugins.flatMap(plugin => plugin.reviewEdit
      ? [plugin.reviewEdit]
      : [])
    if (hooks.length === 0 || this.reviewEdits.length === 0)
      return
    const written = new Map<string, string>()
    const text = (path: string): string | undefined => {
      if (written.has(path))
        return written.get(path)
      const change = changes.find(c => c.path === path)
      if (!change)
        return this.options.text(path)
      return change.type === 'create'
        ? change.content
        : change.type === 'edit'
          ? applyTextEdits(texts.get(path) ?? '', change.edits)
          : undefined
    }
    const ctx = {
      message: this.options.message,
      resource: (id: string) => this.stateById.get(id)?.resource,
      text,
    }
    for (const edit of this.reviewEdits) {
      for (const hook of hooks) {
        for (const write of hook(edit, ctx) ?? [])
          written.set(write.path, write.content)
      }
    }
    for (const [path, content] of written) {
      const index = changes.findIndex(c => c.path === path)
      const before = index === -1
        ? this.options.text(path)
        : texts.get(path)
      if (index === -1 && before === content)
        continue
      const change: FileChange = before === undefined
        ? { type: 'create', path, content }
        : {
            type: 'edit',
            path,
            edits: diffText(before, content),
          }
      if (index === -1)
        changes.push(change)
      else
        changes[index] = change
      texts.set(path, before)
    }
  }

  reviewChange(): FileChange | undefined {
    const reviews = this.state.reviews
    if (!reviews || !this.draft?.changed)
      return undefined
    const next = reviews.store.serialize(sortReviews(this.draft.data))
    if (reviews.text === undefined)
      return { type: 'create', path: reviews.file, content: next }
    return next === reviews.text
      ? undefined
      : {
          type: 'edit',
          path: reviews.file,
          edits: diffText(reviews.text, next),
        }
  }
}

export interface Planner {
  readonly newKeyPaths: (keys: readonly KeyString[]) => { key: KeyString, target: Target, relative: string[] }[]
  readonly plan: (ops: readonly EditOp[], answers?: Answers) => Plan
  readonly apply: (plan: Plan, answers: Answers) => Promise<ApplyResult>
}

export function createPlanner(options: PlannerOptions): Planner {
  const texts = new Map<string, ReadonlyMap<string, string | undefined>>()
  let textsRevision: number | undefined

  /** Gives new reviews an id and a time, and machine records a time, so planning again (after decisions) writes the same file. */
  function withReviewIds(ops: readonly EditOp[], data: ReviewData): readonly EditOp[] {
    const used = new Set<string>()
    const time = new Date().toISOString()
    return ops.map((op) => {
      if (op.type === 'set' && op.machine && op.machine.time === undefined) {
        return {
          ...op,
          machine: { ...op.machine, time },
        }
      }
      if (op.type !== 'review' || (op.id !== undefined && op.time !== undefined))
        return op
      const id = op.id ?? reviewId(id => used.has(id) || findReview(data, id) !== undefined)
      used.add(id)
      return { ...op, id, time: op.time ?? time }
    })
  }

  /** Retry only a file choice that placed a message on the path blocking a later rename. */
  function build(state: PlannerState, ops: readonly EditOp[], answers: Answers): PlanBuilder {
    const candidates: Answers[] = [{}]
    let conflict: unknown
    while (candidates.length) {
      const defaults = candidates.pop()!
      const builder = new PlanBuilder(options, state, answers, defaults)
      try {
        builder.run(ops)
        return builder
      }
      catch (error) {
        if (!isX18nError(error) || error.code !== 'X18N4002' || !builder.conflicts.length)
          throw error
        conflict ??= error
        const earlier = builder.placements.findLast(({ decision, target, path }) =>
          defaults[decision.id] === undefined && builder.conflicts.some(c =>
            c.target.id === target.id && c.path && overlappingPaths(c.path, path)))
        if (earlier) {
          for (const option of [...earlier.decision.options].reverse()) {
            if (option.id !== earlier.decision.default)
              candidates.push({ ...defaults, [earlier.decision.id]: option.id })
          }
        }
      }
    }
    throw conflict
  }

  function planWith(input: readonly EditOp[], answers: Answers): { plan: Plan, texts: ReadonlyMap<string, string | undefined> } {
    const state = options.state()
    const ops = withReviewIds(input, state.reviews?.data ?? noReviews)
    const builder = build(state, ops, answers)
    const result = builder.changes()
    const id = hashText(JSON.stringify({ revision: state.revision, ops, answers }))
    return {
      plan: {
        id,
        revision: state.revision,
        ops,
        ...Object.keys(answers).length && {
          answers: { ...answers },
        },
        changes: result.changes,
        decisions: builder.decisions,
        warnings: builder.warnings,
        keys: [...builder.touched].sort(),
      },
      texts: result.texts,
    }
  }

  async function write(change: FileChange): Promise<FileEvent> {
    if (change.type === 'edit') {
      const current = await options.host.readFile(change.path)
      await options.host.writeFile(change.path, applyTextEdits(current ?? '', change.edits))
      return { type: 'change', path: change.path }
    }
    if (change.type === 'create') {
      await options.host.writeFile(change.path, change.content)
      return { type: 'create', path: change.path }
    }
    await options.host.deleteFile(change.path)
    return { type: 'delete', path: change.path }
  }

  return {
    newKeyPaths(keys) {
      const state = options.state()
      const builder = new PlanBuilder(options, state, {})
      return [
        ...new Set(keys),
      ].filter(key => !options.message(key, state.sourceLocale)).map((key) => {
        const target = builder.pickTarget(key, state.sourceLocale)
        return {
          key,
          target,
          relative: builder.relativePath(key, target)!,
        }
      })
    },
    plan(ops, answers = {}) {
      const result = planWith(ops, answers)
      if (result.plan.revision !== textsRevision) {
        texts.clear()
        textsRevision = result.plan.revision
      }
      texts.set(result.plan.id, result.texts)
      return result.plan
    },
    async apply(plan, answers) {
      if (plan.revision !== options.state().revision)
        throw errors.X18N4004()
      const fresh = Object.keys(answers).length > 0
        ? planWith(plan.ops, {
            ...plan.answers,
            ...answers,
          })
        : { plan, texts: texts.get(plan.id) ?? new Map() }
      if (fresh.plan.decisions.length > 0) {
        throw errors.X18N4003({
          decisions: fresh.plan.decisions.map(d => d.message),
        })
      }
      for (const change of fresh.plan.changes) {
        const current = await options.host.readFile(change.path)
        const expected = fresh.texts.get(change.path)
        if ((change.type !== 'create' && expected !== undefined && current !== expected) || (change.type === 'create' && current !== undefined))
          throw errors.X18N4004({ path: change.path })
      }
      const events: FileEvent[] = []
      for (const change of fresh.plan.changes)
        events.push(await write(change))
      texts.delete(plan.id)
      const result = await options.update(events)
      return { revision: result?.revision ?? options.state().revision, changes: fresh.plan.changes }
    },
  }
}
