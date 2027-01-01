import type { ErrorInfo } from '../errors'
import type { CapabilityConflict } from '../plugins'
import type { PromptData, PromptOptions } from '../project/prompt'
import type { PresetExplanation } from '../resolve'
import type { StaticText } from '../static-text'
import type { ConfigMigration, ExtractTemplate, ResolvedConfig } from './config'
import type { FileEvent } from './host'
import type {
  Diagnostic,
  EditOp,
  KeyString,
  LocaleCode,
  LocaleInfo,
  Message,
  MessageLeaf,
  MessageRef,
  NodeRange,
  Resource,
  ResourceId,
  TextEdit,
  TextRange,
  Usage,
} from './model'
import type { HardString, LocaleCoverage, MessageChange, MessageSyntax, PlaceholderSyntax, Reporter, ScanResult, Scope, TypegenResult } from './plugin'
import type { ApprovalPlan, ApprovalQuery, MachineRecord, ReviewAuthor, ReviewFilter, ReviewThread } from './review'
import type { TranslationJob, TranslationOptions, TranslationRun, Translator } from './translate'

export interface KeyCompletion {
  /** Canonical key of the completion. */
  readonly key: KeyString
  /** Text that resolves to `key` at the slot in the call's own scope and namespace. */
  readonly insert: string
  /** The file whose layer holds the key, when its call reads a file layer that defines it. */
  readonly file?: string | undefined
  readonly range: TextRange
}

export interface MessageParam {
  readonly name: string
  readonly type: string
}

export interface KeyQuery {
  /** Key glob: `*` inside a segment, `**` across segments. */
  readonly glob?: string | undefined
  readonly namespace?: string | undefined
  /** Only keys of one layer: those the file owns, or the global ones without it. */
  readonly file?: string | undefined
  /** Only keys missing (or empty) in this locale. */
  readonly missing?: LocaleCode | undefined
  /** Only keys without usages. */
  readonly unused?: boolean | undefined
}

export interface SearchOptions {
  /** Disable fuzzy (subsequence) matches. Stored-value substrings and enabled template matches still count. */
  readonly exact?: boolean | undefined
  /** Also find messages whose fixed text and ordinary placeholders match the whole query, ignoring case. */
  readonly matchTemplates?: boolean | undefined
}

/** A key found by its value: the best-matching locale, source first on ties. */
export interface SearchMatch {
  readonly key: KeyString
  /** The source file that owns the message, when it belongs to the file layer. */
  readonly file?: string | undefined
  readonly locale: LocaleCode
  readonly value: string
  /** Higher is better; substring hits rank above fuzzy ones. */
  readonly score: number
}

export interface UsageMatch {
  readonly usage: Usage
  /** True for prefix usages that may refer to the key. */
  readonly possible: boolean
}

export interface UsageQuery {
  readonly key?: KeyString | undefined
  /** Every usage of a key under this prefix (subtree). */
  readonly prefix?: KeyString | undefined
  readonly path?: string | undefined
  /** Only usages the given file owns. Without it, every usage of the key, whichever layer reads it. */
  readonly file?: string | undefined
}

export interface KeyInfo {
  readonly key: KeyString
  readonly namespace: string | undefined
  readonly path: readonly string[]
  /** Display label of the key: the first `label` of its messages, source locale first. */
  readonly label: string | undefined
  /** One message per locale that has the key, source locale first. */
  readonly messages: readonly Message[]
  readonly missing: readonly LocaleCode[]
  readonly usages: readonly UsageMatch[]
  readonly diagnostics: readonly Diagnostic[]
  readonly reviews: readonly ReviewThread[]
}

/** The key, or the resource node, under a position. */
export type KeyTarget
  = | { readonly type: 'key', readonly key: KeyString, readonly range: TextRange, readonly source: 'usage' | 'resource', readonly usage?: Usage | undefined }
    | { readonly type: 'subtree', readonly key: KeyString, readonly range: TextRange, readonly source: 'resource' }

/** A key or parent node in a resource file, with its ranges. */
export interface ResourceNode {
  readonly key: KeyString
  readonly range: NodeRange
  /** False for parent objects. */
  readonly leaf: boolean
  readonly locale: LocaleCode
  readonly path: string
}

export interface SourceKeyBinding {
  readonly namespace?: string | undefined
  readonly keyPrefix?: string | undefined
}

export interface Analysis {
  readonly revision: number
  readonly diagnostics: readonly Diagnostic[]
  readonly coverage: readonly LocaleCoverage[]
  readonly unused: readonly KeyString[]
  /** The unused messages by identity: a key one layer still reads is listed here for the layer that does not. */
  readonly unusedMessages: readonly MessageRef[]
  /** Usages whose key is not defined in the source locale. */
  readonly undefinedUsages: readonly Usage[]
}

/** Which unused keys `planUnused` deletes. */
export interface UnusedQuery {
  /** Key glob: `*` inside a segment, `**` across segments. */
  readonly glob?: string | undefined
  readonly namespace?: string | undefined
}

/** An unused key the plan deletes, with the messages it removes. */
export interface UnusedKeyDeletion {
  readonly key: KeyString
  /** The host file of the message's layer, undefined for the shared layer. */
  readonly file?: string | undefined
  /** Complete host set of a multi-host file resource. */
  readonly hosts?: readonly string[] | undefined
  /** Stable id of a multi-host file resource. */
  readonly resource?: ResourceId | undefined
  /** Resource path when a host holds more than one file resource for the key. */
  readonly resourcePath?: string | undefined
  /** One entry per message, in locale order. */
  readonly messages: readonly { readonly locale: LocaleCode, readonly path: string }[]
}

/** An unused message left alone because fully dynamic usages in a scope (`keyPrefix`, namespace) may reach it. */
export interface KeptUnusedKey {
  readonly key: KeyString
  /** The host file of the message's layer, undefined for the shared layer. */
  readonly file?: string | undefined
  /** Complete host set of a multi-host file resource. */
  readonly hosts?: readonly string[] | undefined
  /** Stable id of a multi-host file resource. */
  readonly resource?: ResourceId | undefined
  /** Resource path when a host holds more than one file resource for the key. */
  readonly resourcePath?: string | undefined
  readonly usages: readonly Usage[]
}

/** The bulk delete of unused messages, as data: review it (dry run), then pass `plan` to `apply`. */
export interface UnusedDeletion {
  /** Deletes each message (key and host file) in every locale, in place. Its warnings list the fully dynamic usages that may reach any key. */
  readonly plan: Plan
  /** Sorted by key and then host file. */
  readonly keys: readonly UnusedKeyDeletion[]
  /** Sorted by key and then host file. */
  readonly kept: readonly KeptUnusedKey[]
}

/** Which fixes `planFixes` applies. */
export interface FixQuery {
  /** Also apply `unsafe` fixes (`x18n check --fix=unsafe`). */
  readonly unsafe?: boolean | undefined
}

/** The fixes of many diagnostics, as one plan: review it (dry run), then pass `plan` to `apply`. */
export interface FixPlan {
  /** Deletes first, then the other ops, each planned once. */
  readonly plan: Plan
  /** The diagnostics whose fix is in the plan. */
  readonly fixed: readonly Diagnostic[]
  /** Diagnostics left out because their only bulk fix is `unsafe` and the query does not allow it. */
  readonly skipped: readonly Diagnostic[]
}

export interface ProjectExplanation {
  readonly name: string
  readonly root: string
  readonly presets: readonly PresetExplanation[]
  readonly plugins: readonly string[]
  readonly skipped: readonly { readonly name: string, readonly reason: string }[]
  readonly finders: readonly { readonly id: string, readonly resources: readonly string[] }[]
  /** Candidates dropped because an earlier finder already returned the same resource. */
  readonly duplicates: readonly { readonly path: string, readonly finder: string, readonly keptFrom: string }[]
  readonly formats: readonly { readonly id: string, readonly extensions: readonly string[], readonly resources: number }[]
  readonly scanners: readonly { readonly id: string, readonly extensions: readonly string[], readonly files: number }[]
  readonly conflicts: readonly CapabilityConflict[]
  /** Legacy bare built-in ids mapped at config load time to `x18n:` ids. */
  readonly configMigrations: readonly ConfigMigration[]
  readonly errors: readonly (ErrorInfo & { readonly path?: string | undefined })[]
  readonly config: ResolvedConfig
}

export type FileChange
  = | { readonly type: 'edit', readonly path: string, readonly edits: readonly TextEdit[] }
    | { readonly type: 'create', readonly path: string, readonly content: string }
    | { readonly type: 'delete', readonly path: string }

export interface DecisionOption {
  readonly id: string
  readonly label: string
}

/** A question in a plan that a surface must answer before apply. */
export interface Decision {
  readonly id: string
  readonly message: string
  readonly options: readonly DecisionOption[]
  /** The option picked by `--yes`. */
  readonly default: string
}

export interface Plan {
  readonly id: string
  readonly revision: number
  readonly ops: readonly EditOp[]
  /** File choices already made for this preview. */
  readonly answers?: Answers | undefined
  readonly changes: readonly FileChange[]
  readonly decisions: readonly Decision[]
  readonly warnings: readonly string[]
  /** Keys whose messages or usages the plan changes. */
  readonly keys: readonly KeyString[]
}

export interface Answers { readonly [decisionId: string]: string }

export interface ApplyResult {
  readonly revision: number
  readonly changes: readonly FileChange[]
}

export interface ProjectChange {
  readonly revision: number
  readonly paths: readonly string[]
  readonly keys: readonly KeyString[]
}

export interface FileScan {
  readonly path: string
  readonly result: ScanResult
}

export interface Project {
  readonly name: string
  readonly config: ResolvedConfig
  /** Resolves when discovery, parse, scan and index are done. */
  readonly ready: Promise<void>
  readonly revision: number
  readonly locales: readonly LocaleCode[]
  readonly sourceLocale: LocaleCode
  readonly resources: readonly Resource[]
  /** True when keys carry a namespace (`ns:key`). */
  readonly namespaced: boolean
  readonly reporters: ReadonlyMap<string, Reporter>
  /** Check ids of the registered checks, built-in and plugin. */
  readonly checkIds: readonly string[]
  /** Format ids of the registered formats, built-in and plugin, loaded or lazy. */
  readonly formatIds: readonly string[]
  readonly placeholderSyntaxes: readonly PlaceholderSyntax[]
  /** How message text decodes to the text it renders, merged from every plugin. */
  readonly messageSyntax: MessageSyntax
  /** Extraction templates: config `extract.templates` first, then those of presets. */
  readonly extractTemplates: readonly ExtractTemplate[]
  readonly keys: (query?: KeyQuery) => KeyString[]
  /** Keys whose value in some locale matches the query, best first. */
  readonly search: (query: string, options?: SearchOptions) => SearchMatch[]
  /** One message: the global layer, or the one the given file owns. */
  readonly get: (key: KeyString, file?: string, resource?: ResourceId) => KeyInfo | undefined
  /** The message of a key in a locale: the global layer, or the one the given file owns. */
  readonly message: (key: KeyString, locale: LocaleCode, file?: string, resource?: ResourceId) => Message | undefined
  /** The text `message` renders with no runtime input, or undefined when it needs a param, a plural form or syntax this layer cannot decode. */
  readonly staticText: (key: KeyString, locale: LocaleCode) => StaticText | undefined
  /** The message a usage of `key` shows: the key's own, or one of its derived keys (`item` → `item_other`). */
  readonly lookup: (key: KeyString, locale: LocaleCode, file?: string, resource?: ResourceId) => Message | undefined
  /** Parses user input such as `common:save` or `save` into a key string. */
  readonly parseKey: (input: string) => KeyString
  readonly usages: (query?: UsageQuery) => UsageMatch[]
  readonly keyAt: (path: string, offset: number) => KeyTarget | undefined
  /** Key and parent nodes of a resource file, in file order. */
  readonly nodes: (path: string) => readonly ResourceNode[]
  /** The nodes of a key (or parent) in every locale, source locale first. */
  readonly locations: (key: KeyString) => readonly ResourceNode[]
  /** Source spelling of a static key and the scope that determines it. An unrepresentable key has no spelling. */
  readonly sourceKeyAt: (path: string, range: TextRange, key: KeyString, binding?: SourceKeyBinding) => { raw: string | undefined, scope: Omit<Scope, 'range'> }
  /** Source spellings in input order, accounting for all messages added by the selection. */
  readonly sourceKeysAt: (selections: readonly { path: string, range: TextRange, key: KeyString, binding?: SourceKeyBinding | undefined }[]) => readonly (string | undefined)[]
  /** Completion positions in a source file. */
  readonly keySlots: (path: string) => readonly TextRange[]
  /** Keys that resolve at a key slot, with the spelling to insert in the call's scope and layer. */
  readonly keyCompletions: (path: string, offset: number) => readonly KeyCompletion[]
  /** Placeholder params and inferred types of the message a lookup resolves to. */
  readonly messageParams: (key: KeyString, locale: LocaleCode, file?: string) => readonly MessageParam[]
  readonly hardStrings: (path?: string) => readonly (HardString & { readonly path: string })[]
  readonly analyze: () => Analysis
  /** Loads history from the history providers, after `ready`. `watch` reloads it when a provider sees a change. Analysis runs again once it is loaded. */
  readonly loadHistory: (options?: { readonly watch?: boolean | undefined }) => Promise<void>
  /** When a message last changed. Undefined until history is loaded, and for messages without history. */
  readonly history: (key: KeyString, locale: LocaleCode, file?: string) => MessageChange | undefined
  /** The value a message had at a time (ms), from the provider that knows the message. */
  readonly valueAt: (key: KeyString, locale: LocaleCode, at: number, file?: string) => MessageLeaf | undefined
  /** Review threads, in key order and then locale order. */
  readonly reviews: (filter?: ReviewFilter) => readonly ReviewThread[]
  /** The review file when reviews are on and a review store is registered. */
  readonly reviewFile: string | undefined
  /** Author of new reviews: config `review.author`, else the host identity. */
  readonly reviewAuthor: () => Promise<ReviewAuthor | undefined>
  /** Where a machine-translated message came from, while no human changed or approved its value. */
  readonly machine: (key: KeyString, locale: LocaleCode) => MachineRecord | undefined
  /** Plans many approvals at once (`x18n review approve <glob>`). The query MUST narrow the selection. */
  readonly planApprovals: (query: ApprovalQuery) => ApprovalPlan
  /** The translators of the plugins, by id, in plugin order. */
  readonly translators: ReadonlyMap<string, Translator>
  /** Selects, routes and estimates a translation run. No translator is called. */
  readonly planTranslation: (options: TranslationOptions) => Promise<TranslationJob>
  /** Runs a planned job. Events stream as batches finish; `result` holds the plan to apply. */
  readonly translate: (job: TranslationJob, options?: { readonly signal?: AbortSignal | undefined }) => TranslationRun
  /** Parts of a translate or review prompt for an agent or LLM; render with `renderPrompt`. */
  readonly prompt: (kind: 'translate' | 'review', locale: LocaleCode, options?: PromptOptions) => PromptData
  readonly explain: () => ProjectExplanation
  /** True after `ready` when config enables typegen and the project is TypeScript. A missing plugin target still leaves this true. */
  readonly typegenEnabled: boolean
  /** Generated TypeScript message types, when `typegen` is enabled and a plugin provides a target. */
  readonly typegen: () => TypegenResult | undefined
  /** Generated types after applying rename or delete ops to the source-locale keys, for previewing editor edits. */
  readonly typegenAfter: (ops: readonly EditOp[]) => TypegenResult | undefined
  /** Writes the generated file when it is stale and returns the result. */
  readonly writeTypegen: () => Promise<TypegenResult | undefined>
  readonly localeInfo: (code: LocaleCode) => LocaleInfo
  readonly text: (path: string) => string | undefined
  /** True when the path is a resource file, a scanned source file, or the typegen output. */
  readonly owns: (path: string) => boolean
  /** Preview the whole batch with the supplied decisions. Unanswered decisions use their defaults for the preview. */
  readonly plan: (ops: readonly EditOp[], options?: { readonly answers?: Answers | undefined }) => Plan
  /** Plans the deletion of the unused keys (`analyze().unused`), minus `ignoreKeys` and keys a scoped fully dynamic usage may reach. */
  readonly planUnused: (query?: UnusedQuery) => UnusedDeletion
  /** Plans the first fix of each diagnostic that has a `safe` fix, or also an `unsafe` one with `unsafe: true` (`x18n check --fix`). */
  readonly planFixes: (diagnostics: readonly Diagnostic[], query?: FixQuery) => FixPlan
  readonly apply: (plan: Plan, options?: { readonly answers?: Answers | undefined }) => Promise<ApplyResult>
  /** Re-reads the given files. Hosts with `watch` call this; the LSP calls it for open buffers. */
  readonly update: (events: readonly FileEvent[]) => Promise<ProjectChange | undefined>
  /** Starts watching through the host. */
  readonly watch: () => void
  readonly onChange: (listener: (change: ProjectChange) => void) => () => void
  readonly dispose: () => void
}
