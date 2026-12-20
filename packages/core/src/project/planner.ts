import type { MutableTree } from '../message-tree'
import type { PluginRegistry } from '../plugins'
import type { KeySeparator, ResolvedConfig } from '../types/config'
import type { FileEvent, Host } from '../types/host'
import type { EditOp, ExtractItem, KeyId, KeyString, LocaleCode, Message, MessageLeaf, MessageNode, MessageTree, Resource, ResourceId, TextEdit, Usage } from '../types/model'
import type { BlockInsertion, Format, KeyFile, MessageOp, ReviewEdit } from '../types/plugin'
import type { Answers, ApplyResult, Decision, FileChange, Plan, ProjectChange, UsageMatch } from '../types/project'
import type { ReviewData, ReviewStore } from '../types/review'
import type { ResourceState } from './analysis'
import { errors, isX18nError } from '../errors'
import { isKeyUnder, joinKey, keyJoiner, keySeparatorOf, replaceKeyPrefix, splitKey, splitKeyPath, splitNamespace } from '../keys'
import { applyMessageOpsInPlace, childOf, cloneTree, indexName, isEmptyNode, isMessageLeaf, pathId, sortTree, walkLeaves } from '../message-tree'
import { resourceHosts } from '../resource-hosts'
import { displayResourceId, displayResourcePath, resourceIdOf } from '../resource-id'
import { applyTextEdits, diffText, hashText } from '../text'
import { findReview, noReviews, ReviewDraft, reviewId, reviewLayer, sortReviews, sourceHash, valueHash, valueText } from './reviews'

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
  readonly resolveBlock: (input: { readonly path: string, readonly locale: LocaleCode, readonly namespace: string | undefined, readonly text: string | undefined, readonly resources: readonly Resource[] }) => BlockInsertion | undefined
  readonly message: (key: KeyString, locale: LocaleCode, file?: string, resource?: ResourceId) => Message | undefined
  readonly messages: (key: KeyString, file?: string) => ReadonlyMap<LocaleCode, readonly Message[]> | undefined
  /** Messages of one key and locale in the named layer, without merging layers. */
  readonly messagesInLayer: (key: KeyString, locale: LocaleCode, file?: string) => readonly Message[]
  readonly allKeys: () => readonly KeyString[]
  readonly parents: () => ReadonlySet<KeyString>
  readonly keyIdFor: (target: Pick<Target, 'namespace' | 'keySeparator'>, path: readonly string[]) => KeyId
  readonly readTree: (target: Target, raw: MessageTree) => MessageTree
  /** True when a transform applies to the resource, so its stored paths and its keys differ. */
  readonly isTransformed: (target: Target) => boolean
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
  /** Set for a block the plan inserts into an existing file: the component has no block for that locale yet. */
  readonly createBlock?: { readonly locale: LocaleCode, readonly insertion: BlockInsertion } | undefined
}

interface Work {
  readonly target: Target
  /** A copy of the resource's raw tree with the planned ops applied; the raw tree is never mutated. */
  readonly tree: MutableTree
  /** `isFlatTree` of `tree`, kept until an op changes what it depends on. */
  flat?: boolean | undefined
  readonly ops: MessageOp[]
  /** The key of every op in `ops`, so a later op can tell whether it reached this tree. */
  readonly opKeys: Set<KeyString>
  /** False when a transform stores the tree elsewhere, so a stored path does not name a key. */
  readonly keyed: boolean
  /** Current stored path to the original key range, even after multiple renames. */
  keyRenames: Map<string, TextEdit> | undefined
  formatOnly: boolean
}

interface RenameConflict {
  readonly key: KeyString
  readonly blocker: KeyString
  readonly target: Pick<Target, 'id' | 'path'>
  /** Absent for a logical destination reserved in every resource. */
  readonly path?: readonly string[]
}

type RenameCheck = (target: Target) => RenameConflict | 'gap' | 'name' | undefined
type MovingMessage = Message & { readonly shape?: Shape | undefined }
type MessagesByLocale = ReadonlyMap<LocaleCode, readonly MovingMessage[]>
type ResourceLocation = Pick<Target, 'id' | 'path' | 'locale' | 'namespace' | 'keySeparator'>

interface Placement {
  readonly decisions: readonly Decision[]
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
function shapeOf(tree: MessageTree, path: readonly string[], fallback?: Shape): Shape | undefined {
  // A delete may prune a parent. Only missing parents use this shape when the value is set.
  const shape = path.slice(0, -1).map((_, i) => fallback?.[i] === 'array' || Array.isArray(nodeAt(tree, path.slice(0, i + 1)))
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
function movedShape(source: Shape | undefined, to: readonly string[], below: number): Shape | undefined {
  if (!source || !below)
    return undefined
  const offset = source.length - (to.length - 1)
  const shape = to.slice(0, -1).map((_, i) => i >= to.length - 1 - below && source[i + offset] === 'array'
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

/** One identity for a key and the file that owns it, so the same spelling in two layers stays two messages. */
function layerId(key: KeyString, file: string | undefined): string {
  return file === undefined
    ? key
    : `${file}\u0000${key}`
}

/** True when the code calls `callee`, not a longer identifier that ends with it. */
function calleeUsed(code: string, callee: string): boolean {
  return new RegExp(`(^|[^\\w$])${callee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\(`).test(code)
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
  usages: Usage[] | undefined
  readonly sourceImports = new Map<string, Set<string>>()
  readonly decisions: Decision[] = []
  readonly targetSteps = new Map<string, number>()
  step = 0
  readonly placements: Placement[] = []
  readonly conflicts: RenameConflict[] = []
  /** Each failed write needs at least one of its own earlier choices to change. */
  readonly retries: Decision[][] = []
  placementError: unknown
  readonly warnings: string[] = []
  readonly touched = new Set<KeyString>()
  readonly stateById: ReadonlyMap<string, ResourceState>
  readonly config: ResolvedConfig
  /** Source values set by this plan, by layer and key, for the source records of targets set after them. */
  readonly plannedSource = new Map<string, MessageLeaf>()
  readonly reviewEdits: ReviewEdit[] = []
  draft: ReviewDraft | undefined

  constructor(readonly options: PlannerOptions, readonly state: PlannerState, readonly answers: Answers, readonly defaults = new Map<string, string>()) {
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
        opKeys: new Set(),
        keyed: !this.options.isTransformed(target),
        keyRenames: new Map(),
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
        const id = resourceIdOf({ path: resolved, locale, namespace })
        const target: Target = {
          id,
          path: resolved,
          locale,
          namespace,
          keySeparator: model?.resource.keySeparator,
          format,
          state: undefined,
        }
        this.created.set(id, target)
        return target
      }
    }
    const format = model && this.options.registry.formatById(model.resource.format)
    let path = model && mirrorPath(model.resource.path, model.resource.locale, locale)
    if (model && path && namespace !== undefined && model.resource.namespace !== undefined && model.resource.namespace !== namespace)
      path = mirrorPath(path, model.resource.namespace, namespace)
    if (!model || !format?.serialize || model.resource.block || !path || exists(path))
      throw errors.X18N4005({ key, locale })
    const targetNamespace = namespace ?? model.resource.namespace
    const id = resourceIdOf({ path, locale, namespace: targetNamespace })
    const target: Target = {
      id,
      path,
      locale,
      namespace: targetNamespace,
      keySeparator: model.resource.keySeparator,
      format,
      state: undefined,
    }
    this.created.set(id, target)
    return target
  }

  /** The file a locale finder gives the key, created when it does not exist. */
  keyTarget(key: KeyString, locale: LocaleCode): Target | undefined {
    const file = this.options.resolveKey(key, locale)
    if (!file)
      return undefined
    const existing = this.state.resources.filter(s => s.resource.path === file.path && !s.resource.block)
    if (existing.length > 0) {
      const match = existing.find(s => s.resource.locale === locale && this.relativePath(key, s.resource) !== undefined)
      if (!match)
        throw errors.X18N4005({ key, locale })
      return this.targetOf(match)
    }
    const namespace = this.state.namespaced
      ? this.keyId(key).namespace ?? this.config.namespace.default
      : undefined
    const id = resourceIdOf({ path: file.path, locale, namespace })
    const pending = this.keyFiles.get(id)
    if (pending)
      return pending
    const format = file.format === undefined
      ? this.options.registry.formatFor(file.path)
      : this.options.registry.formatById(file.format)
    if (!format?.serialize)
      throw errors.X18N4005({ key, locale })
    const target: Target = {
      id,
      path: file.path,
      locale,
      namespace,
      format,
      state: undefined,
    }
    this.keyFiles.set(id, target)
    return target
  }

  /** The block of one file for a locale, or a block the finder lets the plan insert when the file has none yet. */
  fileTarget(key: KeyString, locale: LocaleCode, file: string, targetResource?: ResourceId): Target {
    const fits = (s: ResourceState): boolean => this.relativePath(key, s.resource) !== undefined
    if (targetResource !== undefined) {
      const exact = this.state.resources.find(s => s.resource.id === targetResource && s.resource.layer === 'file' && resourceHosts(s.resource).includes(file) && s.resource.locale === locale)
      if (!exact)
        throw errors.X18N4008({ reason: `resource "${targetResource}" cannot hold "${key}" in ${file}` })
      if (!fits(exact))
        throw errors.X18N4008({ reason: `key "${key}" does not belong in resource "${targetResource}" of ${file}` })
      return this.targetOf(exact)
    }
    const own = this.state.resources.find(s => s.resource.layer === 'file' && resourceHosts(s.resource).includes(file) && s.resource.locale === locale && fits(s))
    if (own)
      return this.targetOf(own)
    const namespace = this.keyId(key).namespace
    const insertion = this.options.resolveBlock({
      path: file,
      locale,
      namespace,
      text: this.options.text(file),
      resources: this.state.resources.map(state => state.resource),
    })
    if (!insertion)
      throw errors.X18N4005({ key, locale })
    const format = insertion.format
    if (!format.serialize)
      throw errors.X18N4005({ key, locale })
    return {
      id: `${file}#block:${locale}`,
      path: file,
      locale,
      namespace,
      format,
      state: undefined,
      createBlock: {
        locale,
        insertion,
      },
    }
  }

  /** Placement: the key's own file, then the namespace's resource, then the longest shared prefix, then the first; a tie is a decision. */
  targetsFor(key: KeyString, locale: LocaleCode, file?: string): Target[] {
    const own = this.keyTarget(key, locale)
    if (own)
      return [own]
    // A key of a file layer lands in that file: its own block for the locale, or a new block in the same component.
    if (file !== undefined) {
      return [
        this.fileTarget(key, locale, file),
      ]
    }
    // Without a file the write belongs to the shared layer: an inline component block is only a target when it is
    // named. A `src` block is a locale file on disk, so a component-only project can still write it.
    let inLocale = this.state.resources.filter(s => (s.resource.layer !== 'file' || s.resource.path !== s.resource.file)
      && s.resource.locale === locale
      && this.relativePath(key, s.resource) !== undefined)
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
  pickTarget(key: KeyString, locale: LocaleCode, check: RenameCheck): Target | undefined
  pickTarget(key: KeyString, locale: LocaleCode, check?: RenameCheck): Target | undefined {
    const targets = this.targetsFor(key, locale)
    // Copies of one message share a choice. A later operation can reuse the same key.
    const base = `target:${key}:${locale}`
    const id = (this.targetSteps.get(base) ?? this.step) === this.step
      ? base
      : `target@${this.step}:${key}:${locale}`
    const repeated = this.targetSteps.has(id)
    this.targetSteps.set(id, this.step)
    const answer = this.answers[id]
    if (answer !== undefined && !targets.some(t => t.id === answer))
      throw errors.X18N4004()
    const { safe, blocked } = check
      ? this.renameTargets(targets, check, answer, key)
      : { safe: targets, blocked: [] }
    if (!safe.length)
      return undefined
    const selected = answer === undefined
      ? safe.find(t => t.id === this.defaults.get(id)) ?? safe[0]!
      : safe.find(t => t.id === answer)!
    if (answer !== undefined || repeated)
      return selected
    // A single safe file may have been forced by a choice that blocked another candidate.
    const decisions = this.blockingChoices(blocked)
    if (safe.length > 1) {
      const labelOf = (target: Target): string => {
        const base = displayResourcePath(target)
        return safe.filter(other => displayResourcePath(other) === base).length > 1
          ? `${base} (${target.locale}${target.namespace === undefined
            ? ''
            : `:${target.namespace}`})`
          : base
      }
      const decision = {
        id,
        message: `Which file gets "${key}" in ${locale}?`,
        options: safe.map(t => ({
          id: t.id,
          label: labelOf(t),
        })),
        default: selected.id,
      }
      this.decisions.push(decision)
      decisions.unshift(decision)
    }
    if (decisions.length) {
      const path = this.storedPathFor(this.workFor(selected), this.relativePath(key, selected)!)
      this.placements.push({ decisions, target: selected, path })
    }
    return selected
  }

  choicesAt(id: string, path: readonly string[]): Decision[] {
    return this.placements.flatMap(p => p.target.id === id && overlappingPaths(p.path, path)
      ? p.decisions
      : [])
  }

  blockingChoices(blocked: readonly RenameConflict[]): Decision[] {
    return [
      ...new Set(blocked.flatMap(c => c.path
        ? this.choicesAt(c.target.id, c.path)
        : [])),
    ]
  }

  /** Check only the highest-ranked files. An explicit answer never falls back to another file. */
  renameTargets(targets: Target[], check: RenameCheck, answer: string | undefined, key: KeyString): { safe: Target[], blocked: RenameConflict[] } {
    const blocked: RenameConflict[] = []
    const arrays: Target[] = []
    const safe = targets.filter((target) => {
      const conflict = check(target)
      if (typeof conflict === 'string')
        arrays.push(target)
      else if (conflict)
        blocked.push(conflict)
      return !conflict && !target.state?.resource.readonly
    })
    const refused = blocked.find(c => c.target.id === answer)
    if (refused || (answer === undefined && !safe.length && blocked.length)) {
      const conflicts = refused
        ? [refused]
        : blocked
      this.conflicts.push(...conflicts)
      this.retries.push(this.blockingChoices(conflicts))
      return { safe: [], blocked }
    }
    const invalid = arrays.find(t => t.id === answer) ?? (answer === undefined && !safe.length && arrays[0])
    if (invalid)
      throw errors.X18N4008({ reason: `"${key}" cannot be added to the array in ${invalid.path}.` })
    const readOnly = targets.find(t => t.state?.resource.readonly && t.id === answer)
    if (readOnly || !safe.length)
      throw errors.X18N4001({ path: (readOnly ?? targets[0]!).path })
    return { safe, blocked }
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
      // Every change of a tree goes through here, so the keys stay the record a later op checks.
      if (entry.keyed) {
        const id = this.options.keyIdFor(entry.target, op.path)
        entry.opKeys.add(joinKey(id.namespace, id.path, this.config.keySeparator))
      }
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

  /** Chooses one resource when a layer holds more than one message for a key, asking as a plan decision. */
  pickResource(key: KeyString, locale: LocaleCode, list: readonly Message[], action: 'set' | 'delete'): Message {
    const id = `resource:${action}:${key}:${locale}:${list.map(m => m.resource).sort().join(',')}`
    const answer = this.answers[id] ?? this.defaults.get(id)
    const selected = answer === undefined
      ? list[0]!
      : list.find(message => message.resource === answer)
    if (selected === undefined)
      throw errors.X18N4004()
    if (!this.targetSteps.has(id)) {
      this.targetSteps.set(id, this.step)
      if (!answer) {
        this.decisions.push({
          id,
          message: `Which resource holds "${key}" in ${locale}?`,
          options: list.map((message) => {
            const resource = this.stateById.get(message.resource)?.resource
            return {
              id: message.resource,
              label: resource === undefined
                ? message.resource
                : displayResourcePath(resource),
            }
          }),
          default: list[0]!.resource,
        })
      }
    }
    return selected
  }

  /**
   * Returns the value the set replaced in `before`. Undefined when `replace` is false and the value would replace other keys
   * or a message on its path: the set is then skipped with a warning.
   */
  setValue(key: KeyString, locale: LocaleCode, value: MessageLeaf, replace = true, file?: string, resource?: ResourceId, targetResource?: ResourceId): { readonly before: MessageLeaf | undefined } | undefined {
    const candidates = this.options.messagesInLayer(key, locale, file)
    const existing = resource === undefined
      ? candidates.length > 1
        ? this.pickResource(key, locale, candidates, 'set')
        : candidates[0]
      : candidates.find(message => message.resource === resource)
    if (resource !== undefined && existing === undefined)
      throw errors.X18N4006({ key })
    if (existing) {
      this.touched.add(key)
      const entry = this.workFor(this.targetOf(this.writable(existing.resource)))
      const before = leafAt(entry.tree, existing.storedPath)
      this.pushOp(entry, { type: 'set', path: existing.storedPath, value })
      return { before }
    }
    const target = file === undefined
      ? this.pickTarget(key, locale)
      : this.fileTarget(key, locale, file, targetResource)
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
    if (length < 2)
      return undefined
    const source = this.options.message(key, this.state.sourceLocale)
    if (source) {
      return source.storedPath.length === length
        ? shapeOf(this.stateById.get(source.resource)!.rawTree, source.storedPath)
        : undefined
    }
    // A new item has no source message. Its parent can still be an array of objects.
    for (const s of this.state.resources) {
      if (s.resource.locale !== this.state.sourceLocale)
        continue
      const relative = this.relativePath(key, s.resource)
      if (!relative)
        continue
      const path = s.toStored(relative)
      if (path.length !== length)
        continue
      const shape = shapeOf(this.work.get(s.resource.id)?.tree ?? s.rawTree, path)
      if (shape)
        return shape
    }
    return undefined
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
      const previous = this.work.get(s.resource.id)?.keyRenames?.get(pathId(stored))
      const range = s.ranges.get(pathId(stored))?.key
      const last = next.at(-1)!
      const sameParent = next.length === stored.length && next.slice(0, -1).every((segment, i) => segment === stored[i])
      // An item of an array is moved, not renamed in place: its range is its value.
      if (node === undefined || isMessageLeaf(node) || (!range && !previous) || !sameParent || !safeSegment.test(last) || nodeAt(tree, next) !== undefined || Array.isArray(nodeAt(tree, stored.slice(0, -1))))
        continue
      const entry = this.workFor(this.targetOf(s))
      if (!previous && entry.ops.some(op => overlappingPaths(op.path, stored)))
        entry.keyRenames = undefined
      entry.keyRenames?.delete(pathId(stored))
      entry.keyRenames?.set(pathId(next), {
        range: previous?.range ?? { start: range!.start + s.offset, end: range!.end + s.offset },
        text: last,
      })
      const leaves = [
        ...walkLeaves(node, stored),
      ]
      // Keep shared parents while renaming the only property inside an array item.
      this.applyOps(entry, [
        ...leaves.map(leaf => ({
          type: 'set' as const,
          path: [
            ...next,
            ...leaf.path.slice(stored.length),
          ],
          value: leaf.value,
          ...withShape(shapeOf(tree, leaf.path)),
        })),
        { type: 'delete', path: stored },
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
        let replaced: MessageLeaf | undefined
        try {
          replaced = this.moveMessage(m, to, copies, detached, root)
        }
        catch (error) {
          // A missing or unusable target must not hide a conflict in a later locale.
          if (!isX18nError(error) || !['X18N4001', 'X18N4005', 'X18N4008'].includes(error.code))
            throw error
          this.placementError ??= error
          this.retries.push(this.choicesAt(m.resource, m.storedPath))
          continue
        }
        if (replaced !== undefined && replaced !== m.value) {
          const path = this.stateById.get(m.resource)?.resource.path ?? displayResourceId(m.resource)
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

  moveMessage(m: MovingMessage, to: KeyString, copies: Map<string, readonly string[]>, detached: boolean, root: KeyString): MessageLeaf | undefined {
    const entry = this.messageWork(m)
    const { target } = entry
    const below = Math.max(0, this.keyId(m.key).path.length - this.keyId(root).path.length)
    const shape = 'shape' in m
      ? m.shape
      : shapeOf(target.state?.rawTree ?? entry.tree, m.storedPath)
    const relative = this.relativePath(to, target)
    const own = this.options.resolveKey(to, m.locale)
    if (!relative || (own && own.path !== target.path)) {
      const pathFor = (t: Target): readonly string[] => copies.get(t.id) ?? this.storedPathFor(this.workFor(t), this.relativePath(to, t)!)
      const shapeFor = (path: readonly string[]): Shape | undefined => movedShape(shape, path, below) ?? this.shapeFromSource(to, path.length)
      const dest = this.pickTarget(to, m.locale, (t) => {
        const path = pathFor(t)
        return this.renameConflict(to, t, path, copies) ?? arrayConflict(this.workFor(t).tree, path, shapeFor(path))
      })
      if (!dest)
        return undefined
      if (!detached)
        this.deleteMessage(m)
      const path = pathFor(dest)
      return this.putMessage(m, this.workFor(dest), path, shapeFor(path), copies)
    }

    const separator = this.separatorOf(target)
    const flat = separator !== false && m.storedPath.length === 1 && m.storedPath[0]!.includes(separator)
    const previous = copies.get(target.id)
    const next = previous ?? (flat
      ? [
          relative.join(separator),
        ]
      : this.options.toStored(target, relative))
    const inPlace = !detached && this.canRenameKey(entry, m, next, flat)
    // Deleting the last message in an item can prune the array we are writing back into.
    const parents = shapeOf(entry.tree, next, this.shapeFromSource(to, next.length))
    if (!inPlace && !detached)
      this.deleteMessage(m)
    // Preserve each child's style in a subtree. A single move can leave only literal keys behind.
    const path = inPlace || previous || flat || (below > 0 && m.storedPath.length > 1)
      ? next
      : this.storedPathFor(entry, relative)
    // Deleting a middle array item leaves an empty string at its own index.
    const vacant = !detached && !inPlace && commonPrefix(path, m.storedPath) === m.storedPath.length && leafAt(entry.tree, m.storedPath) === ''
    const conflict = !vacant && this.renameConflict(to, target, path, copies)
    if (conflict) {
      this.conflicts.push(conflict)
      this.retries.push([
        ...this.blockingChoices([conflict]),
        ...this.choicesAt(m.resource, m.storedPath),
      ])
      return undefined
    }
    const moved = movedShape(shape, path, below) ?? parents
    const invalid = arrayConflict(entry.tree, path, moved)
    if (invalid) {
      throw errors.X18N4008({ reason: `"${to}" cannot be added in ${m.locale}: it would ${invalid === 'gap'
        ? 'leave a gap in'
        : 'replace'} an array. An item is added right after the last one.` })
    }
    return this.putMessage(m, entry, path, moved, copies, inPlace)
  }

  /** Array items have no key text. */
  canRenameKey(entry: Work, m: Message, next: readonly string[], flat: boolean): boolean {
    if (Array.isArray(nodeAt(entry.tree, m.storedPath.slice(0, -1))))
      return false
    return next.length === m.storedPath.length
      && next.slice(0, -1).every((segment, i) => segment === m.storedPath[i])
      && (flat ? safeFlat : safeSegment).test(next.at(-1)!)
  }

  putMessage(m: Message, entry: Work, path: readonly string[], shape: Shape | undefined, copies: Map<string, readonly string[]>, inPlace = false): MessageLeaf | undefined {
    const before = leafAt(entry.tree, path)
    const set = {
      type: 'set' as const,
      path,
      value: m.value,
      ...withShape(shape),
    }
    if (inPlace) {
      const range = entry.keyRenames?.get(pathId(m.storedPath))?.range ?? m.range?.key
      if (before !== undefined || !range) {
        entry.keyRenames = undefined
      }
      else {
        entry.keyRenames?.delete(pathId(m.storedPath))
        entry.keyRenames?.set(pathId(path), {
          range,
          text: path.at(-1)!,
        })
      }
      this.applyOps(entry, [
        set,
        { type: 'delete', path: m.storedPath },
      ])
    }
    else {
      this.pushOp(entry, set)
    }
    copies.set(entry.target.id, path)
    this.movePlacements(m.resource, m.storedPath, entry.target, path)
    return before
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

  /** Each call keeps its original range and follows its current key through the batch. */
  rewriteUsages(from: KeyString, to: KeyString, keys: readonly KeyString[]): void {
    this.usages ??= this.options.usageMatches({}).map(match => match.usage)
    const moved = new Set(keys)
    moved.add(from)
    for (const [index, usage] of this.usages.entries()) {
      const key = usage.key
      if (key === undefined || usage.dynamic === 'unknown')
        continue
      const under = isKeyUnder(key, from, this.config.keySeparator)
      if (usage.dynamic === 'prefix') {
        // A partial segment can match a derived plural. Other siblings keep their prefix.
        if (!under && !(key.startsWith(from) && keys.some(k => k.startsWith(key)))) {
          if (from.startsWith(key))
            this.warnings.push(`${usage.path}: dynamic usage "${usage.raw}" may refer to renamed keys and was not updated.`)
          continue
        }
      }
      else if (!moved.has(key) && !(usage.subtree && under)) {
        continue
      }
      const next = replaceKeyPrefix(key, from, to)
      const raw = this.rawFor(usage, next)
      if (raw === undefined) {
        this.warnings.push(usage.dynamic === 'prefix'
          ? `${usage.path}: dynamic usage "${usage.raw}" may refer to renamed keys and was not updated.`
          : `${usage.path}: usage of "${key}" is under the key prefix "${usage.scopePrefix}" and was not updated.`)
      }
      else if (this.editSource(usage.path, { range: usage.range, text: raw }, usage.raw)) {
        this.usages[index] = { ...usage, key: next, raw }
      }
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

  /**
   * True when an earlier op in this plan can have changed messages at, above or below `key`, through a prefix or a
   * derived key. Every other key still matches the index, so its trees need no walk.
   */
  private touchesAround(key: KeyString): boolean {
    const separator = this.config.keySeparator
    for (const entry of this.work.values()) {
      if (!entry.ops.length)
        continue
      // A transform stores the tree elsewhere, so the ops cannot name their keys.
      if (!entry.keyed)
        return true
      for (const touched of entry.opKeys) {
        if (isKeyUnder(touched, key, separator) || isKeyUnder(key, touched, separator) || this.options.basesOf(touched).includes(key))
          return true
      }
    }
    return false
  }

  /** A later rename can move a message created, moved or changed by an earlier operation. */
  currentMessages(from: KeyString): Map<KeyString, Map<LocaleCode, MovingMessage[]>> | undefined {
    if (![
      ...this.work.values(),
    ].some(entry => entry.ops.length)) {
      return undefined
    }
    // The index is still accurate for a key no earlier op reached. Walking every message of every resource on each
    // rename op costs a batch of independent renames one full scan per op.
    if (!this.touchesAround(from))
      return undefined
    const result = new Map<KeyString, Map<LocaleCode, MovingMessage[]>>()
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
        const byLocale = result.get(key) ?? new Map<LocaleCode, MovingMessage[]>()
        const list = byLocale.get(target.locale) ?? []
        list.push({
          key,
          locale: target.locale,
          value,
          resource: target.id,
          storedPath,
          shape: shapeOf(work?.tree ?? this.stateById.get(target.id)!.rawTree, storedPath),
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
    // Without a destination in the index, only an earlier op of this plan can create one. When no op reached any
    // destination, walking the resources finds nothing.
    if (!indexed && ![...destinations].some(key => this.touchesAround(key)))
      return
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
      this.moveReviews(from, to)
    }
    this.reportConflicts(op.to)
    if (this.placementError)
      throw this.placementError
    if (op.usages === false)
      return
    this.rewriteUsages(op.from, op.to, keys)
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

  deleteTargets(key: KeyString, locale: LocaleCode, list: readonly Message[], op: Extract<EditOp, { type: 'delete' }>): readonly Message[] {
    if (op.resource !== undefined || op.hosts !== undefined || op.resourcePath !== undefined)
      return list
    const globals = list.filter(message => this.stateById.get(message.resource)?.resource.layer === 'global')
    if (globals.length <= 1)
      return list
    const chosen = this.pickResource(key, locale, globals, 'delete')
    return list.filter((message) => {
      const layer = this.stateById.get(message.resource)?.resource.layer
      return layer !== 'global' || message.resource === chosen.resource
    })
  }

  delete(op: Extract<EditOp, { type: 'delete' }>): void {
    const keys = this.options.messages(op.key, op.file)
      ? [op.key]
      : this.options.allKeys().filter(key => isKeyUnder(key, op.key, this.config.keySeparator))
    if (keys.length === 0)
      throw errors.X18N4006({ key: op.key })
    const onlyGlobal = op.layer === 'global' && op.file === undefined
    for (const key of keys) {
      this.touched.add(key)
      this.removeReviews(key, op.locales ?? 'all', op.file, !onlyGlobal)
      for (const [locale, list] of this.options.messages(key, op.file) ?? []) {
        if (op.locales !== undefined && op.locales !== 'all' && !op.locales.includes(locale))
          continue
        for (const message of this.deleteTargets(key, locale, list, op)) {
          if (deleteMatches(this.stateById, message, op, onlyGlobal))
            this.deleteMessage(message)
        }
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
      const target = this.extractTarget(item)
      const exists = this.options.message(item.key, this.state.sourceLocale, target.file, target.resource)
        ?? (target.file === undefined
          ? undefined
          : this.options.message(item.key, this.state.sourceLocale))
      if (!exists)
        this.setValue(item.key, this.state.sourceLocale, item.value, true, target.file, undefined, target.resource)
      this.editSource(item.path, { range: item.range, text: item.replacement })
      if (item.imports?.length) {
        const set = this.sourceImports.get(item.path) ?? new Set()
        this.sourceImports.set(item.path, set)
        item.imports.forEach(line => set.add(line))
      }
    }
  }

  /**
   * Where an extracted message goes: the full binding of the call the replacement writes when it is known, else the
   * declared call-spec default. A file layer the component does not own stays in the shared layer.
   */
  extractTarget(item: ExtractItem): { readonly file?: string | undefined, readonly resource?: ResourceId | undefined } {
    const owns = (file: string): boolean => this.state.resources.some(state => state.resource.layer === 'file' && resourceHosts(state.resource).includes(file))
    const binding = item.binding
    if (binding !== undefined) {
      if (binding.layer !== 'file')
        return {}
      const file = binding.file ?? item.path
      if (!owns(file))
        return {}
      const owned = this.state.resources.filter(state => state.resource.layer === 'file' && state.resource.locale === this.state.sourceLocale && resourceHosts(state.resource).includes(file))
      if (binding.resource !== undefined) {
        const resource = owned.find(state => state.resource.id === binding.resource)?.resource.id
        if (resource === undefined)
          throw errors.X18N4008({ reason: `resource "${binding.resource}" cannot hold "${item.key}" in ${file}` })
        return {
          file,
          resource,
        }
      }
      // Several same-locale blocks leave the block unknown, so do not guess one; the shared layer is always read.
      if (owned.length > 1)
        return {}
      return { file }
    }
    if (!owns(item.path))
      return {}
    const call = this.options.config.usage.calls.find(spec => !spec.factory && [spec.callee].flat().some(name => calleeUsed(item.replacement, name)))
    return call?.layer?.default === 'file'
      ? { file: item.path }
      : {}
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

  /** Threads follow a renamed key in the layer that holds them: the global one, then each file layer. */
  moveReviews(from: KeyString, to: KeyString): void {
    const draft = this.reviewDraft()
    if (!draft)
      return
    draft.move(from, to)
    for (const file of Object.keys(draft.data.files ?? {}))
      draft.move(from, to, file)
  }

  /** Threads go with a deleted key in every layer, or only in the layer that a delete names. */
  removeReviews(key: KeyString, locales: 'all' | readonly LocaleCode[], file?: string, everyLayer = true): void {
    const draft = this.reviewDraft()
    if (!draft)
      return
    draft.remove(key, locales, file)
    // A delete without a file takes the key out of every layer, so every layer's threads go with it.
    if (file !== undefined || !everyLayer)
      return
    for (const other of Object.keys(draft.data.files ?? {}))
      draft.remove(key, locales, other)
  }

  /** Records the source value a target was written against, once the project keeps a review file. */
  recordSource(key: KeyString, locale: LocaleCode, force = false, file?: string): void {
    if (locale === this.state.sourceLocale || (!force && this.state.reviews?.text === undefined))
      return
    const source = this.plannedSource.get(layerId(key, file))
      ?? this.options.message(key, this.state.sourceLocale, file)?.value
    if (source !== undefined)
      this.reviewDraft()?.record(key, locale, sourceHash(source), file)
  }

  review(op: Extract<EditOp, { type: 'review' }>): void {
    const draft = this.requireReviews()
    if (!this.options.messages(op.key, op.file))
      throw errors.X18N4006({ key: op.key })
    if (!this.state.locales.includes(op.locale))
      throw errors.X18N4008({ reason: `unknown locale "${op.locale}"` })
    if (op.review === 'suggestion' && op.suggestion === undefined)
      throw errors.X18N4008({ reason: 'a suggestion needs a value' })
    const current = this.options.message(op.key, op.locale, op.file)?.value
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
    }, op.file)
    this.reviewEdited(draft, op.review, op.id!)
  }

  reviewEdited(draft: ReviewDraft, type: ReviewEdit['type'], id: string): void {
    const found = findReview(draft.data, id)!
    const { key, locale, comment } = found
    this.reviewEdits.push({
      type,
      key,
      locale,
      comment,
      comments: reviewLayer(draft.data, found.file).threads[key]![locale]!,
    })
  }

  applySuggestion(id: string): void {
    const draft = this.requireReviews()
    const found = findReview(draft.data, id)
    if (!found)
      throw errors.X18N5004({ id })
    const { key, file, locale, comment } = found
    if (comment.type !== 'suggestion' || comment.suggestion === undefined || comment.resolved)
      throw errors.X18N5005({ id })
    this.setValue(key, locale, comment.suggestion, true, file)
    this.recordSource(key, locale, true, file)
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
    if (this.options.message(op.key, this.state.sourceLocale, op.file) === undefined)
      throw errors.X18N4006({ key: op.key })
    const locales = op.locales ?? this.state.locales.filter(locale => this.options.message(op.key, locale, op.file) !== undefined)
    this.touched.add(op.key)
    for (const locale of locales)
      this.recordSource(op.key, locale, true, op.file)
  }

  set(op: Extract<EditOp, { type: 'set' }>): void {
    const replace = op.replace !== false
    if (!this.setValue(op.key, op.locale, op.value, replace, op.file, op.resource))
      return
    if (op.locale === this.state.sourceLocale)
      this.plannedSource.set(layerId(op.key, op.file), op.value)
    else if (op.value !== '')
      this.recordSource(op.key, op.locale, op.machine !== undefined, op.file)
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
      if (locale !== op.locale && !this.state.fallbacks[locale] && !this.options.message(op.key, locale, op.file))
        this.setValue(op.key, locale, '', replace, op.file)
    }
  }

  run(ops: readonly EditOp[]): void {
    for (const [index, op] of ops.entries()) {
      this.step = index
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
    if (Object.keys(this.answers).some(id => !this.targetSteps.has(id)))
      throw errors.X18N4004()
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
    if (entry.keyRenames) {
      const keys = Array.from(entry.keyRenames.values(), local)
      const edits = target.format.editKeys
        ? target.format.editKeys(s.content, keys, ctx)
        : keys
      if (edits)
        return applyTextEdits(s.content, edits)
    }
    return applyTextEdits(s.content, edit(s.content, entry.ops, ctx))
  }

  /** A resource that is not on disk yet: a new file, or a block appended to the file that owns it. */
  writeNew(entry: Work, changes: FileChange[], texts: Map<string, string | undefined>, blockInserts: Map<string, { insertion: BlockInsertion, blocks: { locale: LocaleCode, content: string }[] }>): void {
    const { target } = entry
    const ctx = {
      path: target.path,
      locale: target.locale,
      namespace: target.namespace,
      indent: this.config.write.indent,
    }
    const tree = this.config.write.sort === false
      ? entry.tree
      : sortTree(entry.tree, this.compare())
    const content = target.format.serialize!(tree, ctx)
    if (target.createBlock) {
      let insert = blockInserts.get(target.path)
      if (!insert) {
        insert = {
          insertion: target.createBlock.insertion,
          blocks: [],
        }
        blockInserts.set(target.path, insert)
      }
      insert.blocks.push({ locale: target.createBlock.locale, content })
      texts.set(target.path, this.state.fileTexts.get(target.path))
      return
    }
    changes.push({
      type: 'create',
      path: target.path,
      content,
    })
    texts.set(target.path, undefined)
  }

  /**
   * New blocks per host file, as one insertion each, so two locales of a component do not overlap.
   */
  appendBlockInserts(blockInserts: ReadonlyMap<string, { readonly insertion: BlockInsertion, readonly blocks: readonly { readonly locale: LocaleCode, readonly content: string }[] }>, resourceEdits: Map<string, TextEdit[]>): void {
    for (const [path, insert] of blockInserts) {
      const list = resourceEdits.get(path) ?? []
      resourceEdits.set(path, list)
      list.push(...insert.insertion.insert(insert.blocks))
    }
  }

  changes(): { changes: FileChange[], texts: Map<string, string | undefined> } {
    const changes: FileChange[] = []
    const texts = new Map<string, string | undefined>()
    const resourceEdits = new Map<string, TextEdit[]>()
    // New blocks per host file, written in one edit so two locales do not overlap.
    const blockInserts = new Map<string, { insertion: BlockInsertion, blocks: { locale: LocaleCode, content: string }[] }>()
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
        this.writeNew(entry, changes, texts, blockInserts)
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
    this.appendBlockInserts(blockInserts, resourceEdits)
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

function deleteMatches(
  stateById: ReadonlyMap<string, ResourceState>,
  message: Message,
  op: Extract<EditOp, { type: 'delete' }>,
  onlyGlobal: boolean,
): boolean {
  const resource = stateById.get(message.resource)?.resource
  if (onlyGlobal && resource?.layer === 'file')
    return false
  if (op.resource !== undefined && message.resource !== op.resource)
    return false
  if (op.hosts !== undefined && (resource === undefined || resourceHosts(resource).join('\u0000') !== op.hosts.join('\u0000')))
    return false
  if (op.resourcePath !== undefined && resource?.path !== op.resourcePath)
    return false
  return true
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

  /** Retry only choices involved in a failed write. A collision can depend on either file. */
  function build(state: PlannerState, ops: readonly EditOp[], answers: Answers): PlanBuilder {
    const tried = new Set<string>()
    const pending: Map<string, string>[] = []
    let defaults = new Map<string, string>()
    function retry(choices: readonly Decision[]): boolean {
      for (const decision of choices.toReversed()) {
        const peers = choices.filter(other => other.id !== decision.id)
        for (const option of decision.options.toReversed()) {
          if (option.id === decision.default)
            continue
          // Trying B with another message in B says nothing about trying B with it in A.
          // Remember pairs of involved placements, never combinations of the whole batch.
          const pairs = (peers.length
            ? peers
            : [decision]).map(other =>
            JSON.stringify([
              decision.id,
              option.id,
              other.id,
              other.default,
            ]))
          if (pairs.every(pair => tried.has(pair)))
            continue
          pairs.forEach(pair => tried.add(pair))
          pending.push(new Map(defaults).set(decision.id, option.id))
        }
      }
      const next = pending.pop()
      if (!next)
        return false
      defaults = next
      return true
    }

    while (true) {
      const builder = new PlanBuilder(options, state, answers, defaults)
      try {
        builder.run(ops)
        return builder
      }
      catch (error) {
        if (!isX18nError(error) || !['X18N4002', 'X18N4008'].includes(error.code) || builder.conflicts.some(c => !c.path))
          throw error
        const [choices] = builder.retries
        if (!choices || builder.retries.some(group => group.length === 0) || !retry(choices))
          throw error
      }
    }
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

  let applying = Promise.resolve()

  async function applyOnce(plan: Plan, answers: Answers): Promise<ApplyResult> {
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
    try {
      for (const change of fresh.plan.changes)
        events.push(await write(change))
    }
    catch (error) {
      if (events.length > 0)
        await options.update(events)
      throw error
    }
    texts.delete(plan.id)
    const result = await options.update(events)
    return { revision: result?.revision ?? options.state().revision, changes: fresh.plan.changes }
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
    apply(plan, answers) {
      const run = applying.then(() => applyOnce(plan, answers))
      applying = run.then(() => undefined, () => undefined)
      return run
    },
  }
}
