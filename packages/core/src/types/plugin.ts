import type { CallSpec, ConfigDraft, ExtractTemplate, GlossaryEntry, KeySeparator, ResolvedConfig, SerializableConfig } from './config'
import type { Disposable, Host } from './host'
import type {
  Diagnostic,
  Fix,
  JsonObject,
  KeyString,
  LocaleCode,
  LocaleInfo,
  Location,
  Message,
  MessageLayer,
  MessageLeaf,
  MessageRef,
  MessageState,
  MessageTree,
  NodeRange,
  Placeholder,
  Resource,
  ResourceBlock,
  ResourceId,
  Severity,
  TextEdit,
  TextRange,
  Usage,
  UsageKind,
} from './model'
import type { ReviewComment, ReviewFilter, ReviewStore, ReviewThread, ReviewType } from './review'
import type { Translator } from './translate'

export interface ConfigContext {
  readonly host: Host
  /** The user config as written, before presets ran. */
  readonly user: SerializableConfig
  /** Dependency names of the project manifests, the same set detection reads. */
  readonly dependencies: ReadonlySet<string>
  readonly hasDependency: (name: string) => boolean
}

export interface ManifestReader {
  /** Unique within its kind. Built-in readers use the `x18n:` prefix. */
  readonly id: string
  /** File name relative to the project root, for example 'package.json'. */
  readonly file: string
  /** Dependency names listed in the manifest. */
  readonly read: (text: string) => readonly string[]
}

export interface DetectContext {
  readonly host: Host
  readonly dependencies: ReadonlySet<string>
  readonly hasDependency: (name: string) => boolean
  readonly hasAnyDependency: (names: readonly string[]) => boolean
  readonly fileExists: (pattern: string) => Promise<boolean>
}

export interface ResourceCandidate {
  readonly path: string
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  /** `file` when only one source file reads the messages of this resource. Default `global`. */
  readonly layer?: MessageLayer | undefined
  /** The source file that owns a single-host `file` layer resource. */
  readonly file?: string | undefined
  /** Sorted unique host files of a multi-host `file` layer resource. `file` is undefined when set. */
  readonly hosts?: readonly string[] | undefined
  /** Format id hint; otherwise picked by extension. */
  readonly format?: string | undefined
  readonly block?: ResourceBlock | undefined
  readonly readonly?: boolean | undefined
  /** Run the file through `Host.executeModule` instead of parsing it (from `ResourceSpec.execute`). Implies read-only. */
  readonly execute?: boolean | undefined
  /** Key separator of the resource, over the config's (from `ResourceSpec.keySeparator`). */
  readonly keySeparator?: KeySeparator | undefined
}

export interface FinderContext {
  readonly host: Host
  readonly config: ResolvedConfig
  /** Extensions of every registered format. */
  readonly extensions: readonly string[]
  /**
   * State that lasts between the discoveries of this project, so a finder does not read and parse the same file twice.
   * The project owns the store: one finder instance serves every project of a workspace.
   */
  readonly cache: FinderCache
  /**
   * The paths that changed since the last discovery, when a change caused this one. A finder MAY use it to skip files
   * that did not change, and MUST still answer with every candidate it has, as it does without it. Undefined asks for a
   * discovery from scratch.
   */
  readonly changed?: readonly string[] | undefined
}

/** One entry per finder, of the type that finder asks for, kept by the project. */
export interface FinderCache {
  get: <T>(key: string, create: () => T) => T
}

export interface LocaleFinder {
  /** Unique within its kind. Built-in finders use the `x18n:` prefix. */
  readonly id: string
  readonly override?: boolean | undefined
  readonly find: (ctx: FinderContext) => Promise<readonly ResourceCandidate[]>
  /**
   * True when a file holds a block this finder reads. A changed file that holds none yet is a plain source file, so the
   * project asks this before deciding whether the change needs a discovery. A cheap test on the text: the finder decides,
   * and the project never reads the syntax of a library.
   */
  readonly holdsBlock?: ((text: string) => boolean) | undefined
  /**
   * Where a new resource for (locale, namespace) should go. Used by edits that create files.
   * `model` is the existing resource the new one would otherwise mirror: the key's source file when it has one.
   */
  readonly resolveNew?: ((target: { readonly locale: LocaleCode, readonly namespace: string | undefined, readonly model: Resource | undefined }, ctx: FinderContext) => string | undefined) | undefined
  /**
   * A file of its own for one key in a locale, for layouts with one file per message. A new message of the key goes
   * there, created with `format` (default: by extension) when it does not exist; a rename moves the message to the
   * file of the new key; a delete that leaves the file empty deletes it.
   */
  readonly resolveKey?: ((target: { readonly key: KeyString, readonly locale: LocaleCode }, ctx: FinderContext) => KeyFile | undefined) | undefined
  /** Inserts one or more new blocks into a host file whose finder owns the block syntax. */
  readonly insertBlock?: ((input: BlockInsertInput, ctx: FinderContext) => BlockInsertion | undefined) | undefined
}

export interface BlockInsertInput {
  readonly path: string
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  readonly text: string | undefined
  readonly resources: readonly Resource[]
}

export interface BlockInsertion {
  /** Format of the block content. */
  readonly format: Format
  /** Text edits inserting the blocks, generated from the original file text. */
  readonly insert: (blocks: readonly { readonly locale: LocaleCode, readonly content: string }[]) => readonly TextEdit[]
}

/** Where one step of a message resolution reads: a layer, a locale and a file for a file layer. */
export interface ResolutionStep {
  /** Key to look up at this step; defaults to the query key. */
  readonly key?: KeyString | undefined
  readonly locale: LocaleCode
  readonly layer: MessageLayer
  /** Host file of a file-layer step; defaults to the query file. */
  readonly file?: string | undefined
}

export interface ResolutionQuery {
  readonly key: KeyString
  readonly locale: LocaleCode
  readonly layer: MessageLayer
  readonly file: string | undefined
}

export interface ResolutionContext {
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  /** A locale, then its fallbacks nearest first. */
  readonly localeChain: (locale: LocaleCode) => readonly LocaleCode[]
  readonly namespace: ResolvedConfig['namespace']
  readonly namespaced: boolean
}

/** Supplies the ordered steps a message lookup walks for a query. The first plugin that returns steps wins. */
export type MessageResolver = (query: ResolutionQuery, ctx: ResolutionContext) => readonly ResolutionStep[] | undefined

/** A binding a preset resolves for one call: its layer and, for a `file` layer, the host file whose messages it reads. */
export interface UsageBinding {
  readonly layer?: MessageLayer | undefined
  readonly file?: string | undefined
  /** Other source files the binding resolution depends on; a change or deletion of one invalidates the calling file. */
  readonly dependencies?: readonly string[] | undefined
}

/** Project data a preset reads to bind calls whose target depends on more than the calling file, such as Vue component scope. */
export interface UsageBindingContext {
  readonly path: string
  readonly config: ResolvedConfig
  readonly host: Host
  /** State that lasts between binding resolutions of this project, like `FinderContext.cache`. */
  readonly cache: FinderCache
  /** Changes when any scanned source file text changes. Presets can use it to cache derived project data. */
  readonly revision: number
  /** Text of a scanned source file, when the project scanned it. */
  readonly text: (path: string) => string | undefined
  /** Sorted paths of the scanned source files. */
  readonly sourcePaths: () => readonly string[]
}

/** Project-level part of `UsageBindingContext`, passed to `usageRevision` hooks. */
export type UsageBindingProjectContext = Omit<UsageBindingContext, 'path'>

/** Resolves the binding of one usage candidate. Returning a binding marks the calling file as dependent on project source data. */
export type UsageBinder = (candidate: UsageCandidate, ctx: UsageBindingContext) => UsageBinding | undefined

/** A token for project data read by usage binders; when it changes, bound files are re-resolved. */
export type UsageRevision = (ctx: UsageBindingProjectContext) => string | number | undefined

/** The file of one key, from a locale finder's `resolveKey`. */
export interface KeyFile {
  readonly path: string
  /** Format id of a new file. Default: the format of its extension. */
  readonly format?: string | undefined
}

export interface FormatContext {
  readonly path: string
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  readonly indent: number | 'tab' | undefined
}

export interface ParseResult {
  readonly tree: MessageTree
  /** Ranges of keys and values (leaves and objects), keyed by `pathId(storedPath)`. */
  readonly ranges?: ReadonlyMap<string, NodeRange> | undefined
  /** What the file says about a message for translators (a note or comment next to it), keyed by `pathId(storedPath)`. */
  readonly descriptions?: ReadonlyMap<string, string> | undefined
  /** The translation state the file records for a message (XLIFF `state`, PO `fuzzy`), keyed by `pathId(storedPath)`. */
  readonly states?: ReadonlyMap<string, MessageState> | undefined
  /** Display labels of keys that do not read well, such as hashes, keyed by `pathId(storedPath)`. */
  readonly labels?: ReadonlyMap<string, string> | undefined
}

export type MessageOp
  = | {
    readonly type: 'set'
    readonly path: readonly string[]
    readonly value: MessageLeaf
    /**
     * What each parent on the path is when it does not exist yet: `shape[i]` is the node at `path.slice(0, i + 1)`.
     * A parent that exists keeps its own shape. Without a shape a new parent is an object.
     */
    readonly shape?: readonly ('array' | 'object')[] | undefined
  }
  | { readonly type: 'delete', readonly path: readonly string[] }

/** A built-in format known by its extensions only: the module behind `load` is imported when a file of that format is read. */
export interface FormatEntry {
  /** File extensions without the dot. */
  readonly extensions: readonly string[]
  /** The module's default export creates a plugin that holds the format. */
  readonly load: PluginLoader
}

/** A format entry under its id, as plugins list it. */
export interface LazyFormat extends FormatEntry {
  /** Unique within its kind. Built-in formats use the `x18n:` prefix. */
  readonly id: string
}

/** A built-in scanner known by its extensions only: the module behind `load` is imported when a file it scans is first scanned. */
export interface ScannerEntry {
  /** File extensions without dot. `*` matches every file. */
  readonly extensions: readonly string[]
  /** The module's default export creates a plugin that holds the scanner. */
  readonly load: PluginLoader
}

/** A scanner entry under its id, as plugins list it. */
export interface LazyScanner extends ScannerEntry {
  /** Unique within its kind. Built-in scanners use the `x18n:` prefix. */
  readonly id: string
}

export interface Format {
  /** Unique within its kind. Built-in formats use the `x18n:` prefix. */
  readonly id: string
  /** Each key occupies one property, even when its name contains the key separator. */
  readonly flatKeys?: boolean | undefined
  /** Adjust key replacements for compound names. Return undefined to use the ordinary edit operations. */
  readonly editKeys?: ((text: string, edits: readonly TextEdit[], ctx: FormatContext) => readonly TextEdit[] | undefined) | undefined
  /** File extensions without the dot. */
  readonly extensions: readonly string[]
  readonly parse: (text: string, ctx: FormatContext) => ParseResult
  /** Edits text in place. Preferred; keeps comments and layout. Ops run in order. */
  readonly edit?: ((text: string, ops: readonly MessageOp[], ctx: FormatContext) => readonly TextEdit[]) | undefined
  /** Full serialization. Used to create files, and when `edit` is missing. */
  readonly serialize?: ((tree: MessageTree, ctx: FormatContext) => string) | undefined
}

export interface SourceFile {
  readonly path: string
  readonly text: string
  /** Extension without the dot. */
  readonly extension: string
}

export interface ScanContext {
  readonly config: ResolvedConfig
  /** Call specs after `usage.ignoreCallees`. */
  readonly calls: readonly CallSpec[]
}

export interface UsageCandidate {
  readonly raw: string
  readonly range: TextRange
  /** Range of the whole call that holds the key, when the scanner knows it. */
  readonly expression?: TextRange | undefined
  /** Names of the params the call passes, when they are all static. */
  readonly params?: readonly string[] | undefined
  /** Values of the params that are static strings, by name. */
  readonly paramValues?: Readonly<Record<string, string>> | undefined
  /** Whole call range, including calls whose key is dynamic, for signature help. */
  readonly callRange?: TextRange | undefined
  /** Argument ranges of the call, in source order, for signature help. */
  readonly callArgs?: readonly TextRange[] | undefined
  /** Range of the params object literal, when the call passes one the scanner can read. */
  readonly paramsRange?: TextRange | undefined
  /** Option names the library reads itself from the params object (`CallSpec.params.options`). */
  readonly paramsOptions?: readonly string[] | undefined
  /** The default value the call writes in code. */
  readonly defaultValue?: string | undefined
  /** A description of the message written next to the key in code. */
  readonly description?: string | undefined
  /** The call takes the whole subtree under the key (`CallSpec.subtree`). */
  readonly subtree?: boolean | undefined
  /** `false` when the call does not return the message text. */
  readonly text?: boolean | undefined
  readonly kind: UsageKind
  readonly dynamic: false | 'prefix' | 'unknown'
  /** `file` when the translate function reads the messages of its own file. Default `global`. */
  readonly layer?: MessageLayer | undefined
  /** Value of the layer option (`CallSpec.layer.option`) when readable: `null` when present but unreadable, undefined when the call omits it. */
  readonly layerOption?: string | null | undefined
  /** The usage reads its template owner's composer, as `<i18n-t keypath>` does; a preset's usage binder resolves its layer. */
  readonly templateOwner?: boolean | undefined
  readonly namespace?: string | undefined
  readonly keyPrefix?: string | undefined
  /** The namespace comes from code the scanner cannot read: only a key written with its namespace (`ns:key`) resolves. */
  readonly unreadableNamespace?: boolean | undefined
  /** The key prefix comes from code the scanner cannot read: only a key written with its namespace (`ns:key`) resolves. */
  readonly unreadableKeyPrefix?: boolean | undefined
  readonly locale?: LocaleCode | undefined
}

/** A region of code with a default namespace or key prefix. */
export interface Scope {
  readonly range: TextRange
  readonly namespace?: string | undefined
  readonly keyPrefix?: string | undefined
  /** The key prefix applies only to keys it defines; others resolve without it, as page messages that extend global ones. */
  readonly optionalPrefix?: boolean | undefined
  /** With `optionalPrefix`: more prefixes to try after `keyPrefix`, in order. */
  readonly otherPrefixes?: readonly string[] | undefined
  /** With `optionalPrefix`: a prefixed key counts in the fallback namespaces too. */
  readonly prefixInFallback?: boolean | undefined
}

export interface HardString {
  readonly text: string
  /** Range of the whole literal, quotes included: what a replacement rewrites. */
  readonly range: TextRange
  readonly kind: string
  /** Template arguments: `${name}` becomes `{name}` in the message, the expression is passed to the call. */
  readonly args?: readonly { readonly name: string, readonly expression: string }[] | undefined
  /** Attribute name for attribute kinds. */
  readonly attribute?: string | undefined
}

export interface ScanResult {
  readonly usages: readonly UsageCandidate[]
  readonly scopes?: readonly Scope[] | undefined
  /** Positions where completion of a key makes sense. */
  readonly keySlots?: readonly TextRange[] | undefined
  /** Hard strings found while walking the same AST, for extraction. */
  readonly hardStrings?: readonly HardString[] | undefined
}

export interface Scanner {
  /** Unique within its kind. Built-in scanners use the `x18n:` prefix. */
  readonly id: string
  /** File extensions without dot. `*` matches every file. */
  readonly extensions: readonly string[]
  readonly runtime?: 'any' | 'node' | undefined
  readonly scan: (file: SourceFile, ctx: ScanContext) => ScanResult | Promise<ScanResult>
}

export interface Extractor {
  /** Unique within its kind. Built-in extractors use the `x18n:` prefix. */
  readonly id: string
  /** Replacement templates per hard-string kind for this library. */
  readonly templates: readonly ExtractTemplate[]
}

export interface DiagnosticInput {
  readonly message: string
  readonly key?: KeyString | undefined
  /** The source file that owns the message, when the diagnostic is about a message of the file layer. */
  readonly file?: string | undefined
  /** Exact resource of a multi-host file layer message. */
  readonly resource?: ResourceId | undefined
  readonly locale?: LocaleCode | undefined
  /** Defaults to the message range of `key` in `locale` (or the source locale). */
  readonly location?: Location | undefined
  readonly severity?: Severity | undefined
  readonly fixes?: readonly Fix[] | undefined
}

export interface LocaleCoverage {
  readonly locale: LocaleCode
  readonly total: number
  readonly translated: number
  readonly missing: readonly KeyString[]
  readonly empty: readonly KeyString[]
  /** Translated keys whose message last changed before the source message. */
  readonly outdated: readonly KeyString[]
  /** Translated keys that the format marks `needs-review`. */
  readonly needsReview: readonly KeyString[]
  /** Translated keys that the format marks `reviewed`. */
  readonly reviewed: readonly KeyString[]
}

/** When a message last changed, as a history provider knows it. */
export interface MessageChange {
  /** Milliseconds since the epoch. `Infinity` for a change not yet known to the provider. */
  readonly updatedAt: number
  /** A provider revision, such as a commit sha. */
  readonly revision?: string | undefined
  readonly author?: string | undefined
  /** The value the provider knows. A different current value is a local change. */
  readonly value?: MessageLeaf | undefined
}

export interface MessageHistory {
  readonly changes: ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, MessageChange>>
  /** The same for the messages a source file owns, by that file. */
  readonly files?: ReadonlyMap<string, ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, MessageChange>>> | undefined
  /** The value a message had at a time, for translate prompts of stale messages. */
  readonly valueAt?: ((key: KeyString, locale: LocaleCode, at: number, file?: string) => MessageLeaf | undefined) | undefined
}

export interface HistoryContext {
  readonly host: Host
  readonly config: ResolvedConfig
  readonly resources: readonly Resource[]
  /** Messages of a resource in another version of its file, read like the current file. Undefined for embedded resources and parse errors. */
  readonly messagesIn: (resource: Resource, text: string) => ReadonlyMap<KeyString, MessageLeaf> | undefined
}

export interface HistoryProvider {
  /** Unique within its kind. Built-in providers use the `x18n:` prefix. */
  readonly id: string
  /** Reads when each message last changed. Undefined when the provider has nothing for this project. */
  readonly load: (ctx: HistoryContext) => Promise<MessageHistory | undefined>
  /** Calls `onChange` when the history changes outside resource files, for example on a commit. */
  readonly watch?: ((ctx: HistoryContext, onChange: () => void) => Disposable) | undefined
}

/** A key that is one plural form of a base key, such as `item_one` of `item`. */
export interface PluralForm {
  readonly type: Intl.PluralRuleType
  readonly category: Intl.LDMLPluralRule
  /** The sibling key of another category. */
  readonly keyOf: (category: Intl.LDMLPluralRule) => KeyString
}

export interface CheckContext {
  readonly config: ResolvedConfig
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  /** The locales a locale falls back to, nearest first. Empty for a locale without a fallback. */
  readonly fallbacks: (locale: LocaleCode) => readonly LocaleCode[]
  readonly resources: readonly Resource[]
  /** Options from `[severity, options]` in config. */
  readonly options: JsonObject
  /** True when at least one scanner is registered. */
  readonly hasScanners: boolean
  readonly keys: () => readonly KeyString[]
  /** The keys of one layer: the global one without `file`, else those the file owns. */
  readonly keysOf: (file?: string) => readonly KeyString[]
  /** The source files that own `file` layer messages, sorted. Each one is a layer of its own. */
  readonly layers: () => readonly string[]
  readonly messages: (locale?: LocaleCode) => Iterable<Message>
  /** A message of the key: the global layer first, then any file layer. A `file` reads that layer's message only. */
  readonly message: (key: KeyString, locale: LocaleCode, file?: string) => Message | undefined
  /** The message the resolution chain reaches for a call in `file`, or the shared layer without one. */
  readonly lookup: (key: KeyString, locale: LocaleCode, file?: string) => Message | undefined
  /** True when the locale resolves to a message in the key's layer: a non-empty message in any step, or a message of the locale itself (even empty). */
  readonly resolves: (key: KeyString, locale: LocaleCode, file?: string) => boolean
  /**
   * Every resource message of a key in a locale, more than one when duplicated across files. With `file`, the messages of
   * that file's layer only, which is where a duplicate inside one component shows up.
   */
  readonly duplicates: (key: KeyString, locale: LocaleCode, file?: string) => readonly Message[]
  /** The plural form a key is, from the `{plural}` and `{ordinal}` derived-key rules. */
  readonly formOf: (key: KeyString) => PluralForm | undefined
  readonly usages: () => Iterable<Usage>
  readonly coverage: () => readonly LocaleCoverage[]
  readonly unused: () => readonly KeyString[]
  /**
   * The unused messages by identity: a key and the file that owns it, or the global layer. A key that one layer still reads
   * is listed here for the layer that does not, which a delete can then take on its own.
   */
  readonly unusedMessages: () => readonly MessageRef[]
  /** True for an array item that a delete emptied: it keeps its index, and it is not a message to report. */
  readonly removed: (key: KeyString) => boolean
  /** Fully dynamic usages in a scope (`keyPrefix`, namespace) that may reach the key. `planUnused` keeps a key they reach. */
  readonly dynamicUsages: (key: KeyString) => readonly Usage[]
  /** Usages whose key is not defined in the source locale. */
  readonly undefinedUsages: () => readonly Usage[]
  readonly placeholders: (value: string) => readonly Placeholder[]
  readonly placeholderSyntaxes: readonly PlaceholderSyntax[]
  /** Errors reported by the `validate` of every placeholder syntax. */
  readonly syntaxErrors: (value: string) => readonly string[]
  readonly localeInfo: (code: LocaleCode) => LocaleInfo
  readonly typegen: TypegenResult | undefined
  readonly text: (path: string) => string | undefined
  readonly hardStrings: () => Iterable<HardString & { readonly path: string }>
  /** When a message last changed, from the history providers. Undefined until history is loaded. */
  readonly history: (key: KeyString, locale: LocaleCode, file?: string) => MessageChange | undefined
  /** True when a review records the target as written against the current source of its layer (`review mark-fresh`). */
  readonly fresh: (key: KeyString, locale: LocaleCode, file?: string) => boolean
  readonly reviews: (filter?: ReviewFilter) => readonly ReviewThread[]
}

export interface Check {
  /** Unique within its kind. Built-in checks use the `x18n:` prefix. */
  readonly id: string
  readonly defaultSeverity: Severity | 'off'
  readonly description?: string | undefined
  readonly docs?: string | undefined
  readonly override?: boolean | undefined
  readonly run: (ctx: CheckContext) => Iterable<DiagnosticInput>
  /** Safe to rerun for only the changed message keys: `messages()` and key lookups are filtered to them. */
  readonly incremental?: boolean | undefined
  /** Judges one candidate value on its own, without the project. Translation runs call it on every translator output. */
  readonly message?: ((input: MessageCheckInput) => Iterable<MessageDiagnostic>) | undefined
}

/** One candidate value of a message, for `Check.message`. */
export interface MessageCheckInput {
  readonly key: KeyString
  readonly locale: LocaleCode
  readonly value: string
  readonly source: string
  readonly sourceLocale: LocaleCode
  readonly localeInfo: LocaleInfo
  readonly sourceLocaleInfo: LocaleInfo
  /** Placeholders of a value, by every placeholder syntax of the project. */
  readonly placeholders: (value: string) => readonly Placeholder[]
  readonly glossary: readonly GlossaryEntry[]
  /** The options of the check from config. */
  readonly options: JsonObject
}

export interface MessageDiagnostic {
  readonly message: string
  /** Default: the check's configured level. */
  readonly severity?: Severity | undefined
}

/** What `transformTranslation` gets beside the value. */
export interface TransformTranslationContext {
  readonly key: KeyString
  readonly source: string
  readonly from: LocaleCode
  readonly to: LocaleCode
  readonly translator: string
}

export interface ReportSummary {
  readonly errors: number
  readonly warnings: number
  readonly infos: number
  readonly files: number
}

export interface ReportInput {
  readonly project: string
  /** File text, for code frames and line numbers. */
  readonly text: (path: string) => string | undefined
  readonly diagnostics: readonly Diagnostic[]
  readonly coverage: readonly LocaleCoverage[]
  readonly summary: ReportSummary
  /** Set with `x18n check --fix`; `diagnostics` are then the ones left after the fixes (or before them, in a dry run). */
  readonly fix?: FixSummary | undefined
}

/** What `x18n check --fix` did in a project. */
export interface FixSummary {
  /** False in a dry run. */
  readonly applied: boolean
  /** Diagnostics whose fix is in the plan. */
  readonly fixed: number
  /** Diagnostics left out because their only bulk fix is `unsafe` (pass `--fix=unsafe`). */
  readonly skipped: number
  /** Files the plan writes, relative to the project root. */
  readonly files: readonly string[]
  readonly warnings: readonly string[]
}

/** What a check baseline left out (`x18n check --baseline`). */
export interface BaselineSummary {
  /** Known diagnostics that the baseline left out of the report. */
  readonly suppressed: number
  /** Known diagnostic occurrences that passed the filters but did not match a diagnostic in this run. */
  readonly fixed: number
}

export interface ReporterContext {
  /** Turns a project path into the path to print (relative to the cwd). */
  readonly displayPath: (path: string, project: string) => string
  readonly color: boolean
  /** Set when a baseline applies; the inputs then hold only new diagnostics. */
  readonly baseline?: BaselineSummary | undefined
}

export interface Reporter {
  /** Unique within its kind. Built-in reporters use the `x18n:` prefix. */
  readonly id: string
  readonly override?: boolean | undefined
  readonly report: (inputs: readonly ReportInput[], ctx: ReporterContext) => string | Promise<string>
}

export interface PlaceholderSyntax {
  /** Unique within its kind. Built-in syntaxes use the `x18n:` prefix. */
  readonly id: string
  readonly find: (value: string) => readonly Placeholder[]
  /** TypeScript type of a param occurrence. Default: `string | number`. */
  readonly paramType?: ((text: string) => string) | undefined
  /**
   * Opt these occurrences into whole-message search. Literal spans are blanked, preserving offsets.
   * Called once per message, even with no occurrences, so a rule can reject unsupported syntax.
   */
  readonly canMatchTemplate?: ((syntaxText: string, occurrences: readonly Placeholder[]) => boolean) | undefined
  /** Syntax errors in a value, for the `x18n:invalid-syntax` check. */
  readonly validate?: ((value: string) => readonly string[]) | undefined
  /** Text used in prompts, for example `{name}`. */
  readonly example?: string | undefined
  /** The placeholder name is another key (vue-i18n `@:key`, i18next `$t(key)`), which then counts as used. */
  readonly reference?: boolean | undefined
  /** Names the library always passes, which a translation may leave out or add (vue-i18n `n` and `count`). */
  readonly implicit?: readonly string[] | undefined
}

/** A span of a message value that the message syntax decodes to fixed text, such as a quoted character. */
export interface MessageLiteral {
  readonly syntax: string
  /** Text as written, for example `{'@'}`. */
  readonly text: string
  /** The text it stands for, for example `@`. */
  readonly value: string
  readonly range: TextRange
}

/** Text that a message syntax decodes to fixed text. A plugin registers the forms its library has. */
export interface LiteralSyntax {
  /** Unique within its kind. Built-in literals use the `x18n:` prefix. */
  readonly id: string
  /** Every literal span of a value, in value order. */
  readonly find: (value: string) => readonly MessageLiteral[]
}

/**
 * How a message's text becomes the text it renders, when no runtime input is involved. Merged from
 * every plugin, so a project with two libraries fails closed on both.
 */
export interface MessageSyntax {
  /** Text the syntax decodes to fixed text: an escaped character, a quoted literal. */
  readonly literals?: readonly LiteralSyntax[] | undefined
  /** Characters that start syntax whose text is not the character itself, such as a linked message. */
  readonly reserved?: string | undefined
}

export interface KeyContext {
  readonly path: string
  /** The resolved key separator, so a key written with brackets splits the way the project reads keys. */
  readonly keySeparator: KeySeparator
}

export interface ResourceTransformContext {
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  readonly path: string
}

/**
 * Changes how a resource's tree maps to keys, for example Rails' top-level locale key
 * or Chrome's `{ "name": { "message": "..." } }`. Edits go to the stored paths.
 */
export interface ResourceTransform {
  /** Whether the transform applies to a resource. Default: every resource. */
  readonly applies?: ((ctx: ResourceTransformContext) => boolean) | undefined
  readonly read: (tree: MessageTree, ctx: ResourceTransformContext) => MessageTree
  /** The path in the file of a key path of the transformed tree. */
  readonly toStored: (path: readonly string[], ctx: ResourceTransformContext) => string[]
  /** Descriptions that the stored tree holds beside the messages, such as `{ "name": { "message": "...", "description": "..." } }`, keyed by `pathId(storedPath)`. */
  readonly describe?: ((tree: MessageTree, ctx: ResourceTransformContext) => ReadonlyMap<string, string>) | undefined
}

/** A review edit of a plan, after it is applied to the review data. */
export interface ReviewEdit {
  /** The review type of a new comment, or the op that resolved or applied one. */
  readonly type: ReviewType | 'resolve-review' | 'apply-suggestion'
  readonly key: KeyString
  readonly locale: LocaleCode
  /** The new comment, or the comment that was resolved or applied. */
  readonly comment: ReviewComment
  /** The thread of the message after the edit, oldest first. */
  readonly comments: readonly ReviewComment[]
}

export interface ReviewEditContext {
  /** A message before the plan. */
  readonly message: (key: KeyString, locale: LocaleCode) => Message | undefined
  readonly resource: (id: ResourceId) => Resource | undefined
  /** The text of a project file as the plan leaves it so far, including earlier writes of `reviewEdit` hooks. */
  readonly text: (path: string) => string | undefined
}

/** The full new content of a file, which core puts into the plan. */
export interface FileWrite {
  readonly path: string
  readonly content: string
}

export interface PromptDraft {
  readonly rules: string[]
  readonly notes: string[]
}

export interface PromptContext {
  readonly sourceLocale: LocaleCode
  readonly targetLocale: LocaleCode
  readonly localeInfo: LocaleInfo
}

export interface TypegenParam {
  readonly name: string
  /** TypeScript type of the parameter, for example `string | number` or `Date`. */
  readonly type: string
}

/** One source-locale key as typegen sees it. */
export interface TypegenKey {
  readonly key: KeyString
  readonly namespace: string | undefined
  /** Path segments after the namespace. */
  readonly path: readonly string[]
  readonly value: MessageLeaf
  readonly params: readonly TypegenParam[]
}

export interface TypegenData {
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  readonly namespaced: boolean
  readonly keySeparator: KeySeparator
  readonly namespaceSeparator: string | false
  readonly defaultNamespace: string | undefined
  /** Source-locale global keys, sorted by key. */
  readonly keys: readonly TypegenKey[]
}

/** Emits the `.d.ts` content for a typegen target, such as a library's own message augmentation. */
export interface TypegenTarget {
  readonly id: string
  readonly emit: (data: TypegenData) => string
}

export interface TypegenResult {
  readonly path: string
  readonly content: string
  /** The current text of the generated file, when it exists. */
  readonly current: string | undefined
  readonly stale: boolean
  readonly target: string
}

export interface Plugin {
  /** Unique, kebab-case. Built-ins use the `x18n:` prefix. */
  readonly name: string
  readonly enforce?: 'pre' | 'post' | undefined
  /** Where the plugin can run. Default 'any'. */
  readonly runtime?: 'any' | 'node' | undefined

  /** Change the config before it is final. Presets use this to set defaults. */
  readonly config?: ((config: ConfigDraft, ctx: ConfigContext) => void | Promise<void>) | undefined
  readonly configResolved?: ((config: ResolvedConfig) => void) | undefined

  readonly manifests?: readonly ManifestReader[] | undefined
  readonly localeFinders?: readonly LocaleFinder[] | undefined
  readonly formats?: readonly Format[] | undefined
  /** Formats that load their module when a file of that format is first read. */
  readonly lazyFormats?: readonly LazyFormat[] | undefined
  /** Scanners that load their module when a file they scan is first scanned. */
  readonly lazyScanners?: readonly LazyScanner[] | undefined
  readonly scanners?: readonly Scanner[] | undefined
  readonly extractors?: readonly Extractor[] | undefined
  readonly checks?: readonly Check[] | undefined
  readonly reporters?: readonly Reporter[] | undefined
  readonly placeholders?: readonly PlaceholderSyntax[] | undefined
  readonly messageSyntax?: MessageSyntax | undefined
  readonly histories?: readonly HistoryProvider[] | undefined
  /** Only one store is active: the last one, so a plugin's store replaces the built-in one. */
  readonly reviewStores?: readonly ReviewStore[] | undefined

  /** Turns raw key text into canonical form. The first plugin that returns a value wins. */
  readonly normalizeKey?: ((raw: string, ctx: KeyContext) => string | undefined) | undefined
  /** Supplies the ordered message resolution chain. The first plugin that returns steps wins. */
  readonly resolveMessage?: MessageResolver | undefined
  /** Resolves the layer or target file of a call against project-provided data such as a component graph. */
  readonly bindUsage?: UsageBinder | undefined
  /** Returns a token for project data used by `bindUsage`; when it changes, bound usages are re-resolved. */
  readonly usageRevision?: UsageRevision | undefined
  readonly derivedKeys?: readonly string[] | undefined
  readonly transformResource?: ResourceTransform | undefined
  readonly translatePrompt?: ((draft: PromptDraft, ctx: PromptContext) => void) | undefined
  /** Machine translation services and models. */
  readonly translators?: readonly Translator[] | undefined
  /** Changes a translator's output before the message checks run (typography, casing). Runs in plugin order. */
  readonly transformTranslation?: ((value: string, ctx: TransformTranslationContext) => string) | undefined
  /** Called for each review edit of a plan, in op order. The writes it returns go into the same plan. */
  readonly reviewEdit?: ((edit: ReviewEdit, ctx: ReviewEditContext) => readonly FileWrite[] | undefined) | undefined
  /** Display data for a locale code. The first plugin that returns a value wins. */
  readonly localeInfo?: ((code: LocaleCode) => Partial<LocaleInfo> | undefined) | undefined
  /** Emits TypeScript message types as the library's own augmentation. A string names a target id from another plugin (for YAML plugins). */
  readonly typegen?: TypegenTarget | string | undefined
}

export interface Preset {
  readonly name: string
  /** Decides if the preset applies. Without `detect`, the preset applies only when listed in config. */
  readonly detect?: ((ctx: DetectContext) => boolean | Promise<boolean>) | undefined
  /** When true and detected, presets that come after it are not applied. */
  readonly exclusive?: boolean | undefined
  readonly plugins: readonly (Plugin | Preset)[]
}

/** A preset factory as referenced by name from YAML and JSON configs. */
export type PresetFactory = (options?: JsonObject) => Preset

/** Loads a plugin on demand, usually `() => import('./plugin')`: the module's default export creates it. */
export type PluginLoader = () => Promise<{ readonly default: () => Plugin }>

/** Loads a reporter on demand, usually `() => import('./reporter')`: the module's default export is the reporter. */
export type ReporterLoader = () => Promise<{ readonly default: Reporter }>

/** Loads a preset on demand, usually `() => import('./preset')`: the module's default export is the factory. */
export type PresetLoader = () => Promise<{ readonly default: PresetFactory }>

/** When a built-in preset applies. Cheap, so it stays loaded while the preset module does not. */
export interface PresetDetection {
  /** Without `detect`, the preset applies only when listed in config. */
  readonly detect?: ((ctx: DetectContext) => boolean | Promise<boolean>) | undefined
  /** When true and detected, presets that come after it are not applied. */
  readonly exclusive?: boolean | undefined
}

/**
 * A built-in preset split in two: the detection is always loaded; the module behind `load`
 * is imported only when it passes or the preset is listed in config.
 */
export interface PresetEntry extends PresetDetection {
  readonly load: PresetLoader
}
