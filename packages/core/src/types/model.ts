import type { KeySeparator } from './config'
import type { ReviewAuthor, ReviewType } from './review'
import type { MachineSource } from './translate'

// Domain names from the glossary. Branding them would force a cast at every boundary.
/* eslint-disable slop/no-trivial-type-aliases */
/** A locale code exactly as written in paths and files: `en`, `zh_CN`, `pt-BR`. Never normalized. */
export type LocaleCode = string

/** Canonical key string: `ns:a.b.c`, or `a.b.c` without namespace. */
export type KeyString = string

/** Resource id: the path, optional block index, locale and namespace with unambiguous encoding. */
export type ResourceId = string
/* eslint-enable slop/no-trivial-type-aliases */

export type MessageLeaf = string | number | boolean | null

/** A message, an object of nodes, or an array of nodes. An array item is keyed by its index (`list.0`). */
export type MessageNode = MessageLeaf | MessageTree | readonly MessageNode[]

export interface MessageTree {
  readonly [segment: string]: MessageNode
}

/** UTF-16 offsets, the same as JS strings. */
export interface TextRange {
  readonly start: number
  readonly end: number
}

export interface TextEdit {
  readonly range: TextRange
  readonly text: string
}

/** Ranges of a key and its value (or object) in the resource text. */
export interface NodeRange {
  readonly key: TextRange
  readonly value: TextRange
}

export interface KeyId {
  readonly namespace: string | undefined
  readonly path: readonly string[]
}

/** Display data from a lenient parse of a code. Never changes the code itself. */
export interface LocaleInfo {
  readonly code: LocaleCode
  readonly language: string | undefined
  readonly region: string | undefined
  readonly displayName: string | undefined
  readonly flag: string | undefined
  /** The plural categories a message may have. */
  readonly pluralCategories: readonly Intl.LDMLPluralRule[]
  /** Categories of ordinal numbers (1st, 2nd), which differ from the cardinal ones. */
  readonly ordinalCategories: readonly Intl.LDMLPluralRule[]
  /** The plural categories a message must have: those whole numbers select. French may leave out `many`, from 1,000,000 only. */
  readonly requiredPluralCategories: readonly Intl.LDMLPluralRule[]
  readonly requiredOrdinalCategories: readonly Intl.LDMLPluralRule[]
}

/** One message: its key, and the source file that owns it when it belongs to the file layer. */
export interface MessageRef {
  readonly key: KeyString
  readonly file: string | undefined
  /** Complete host set of a multi-host file resource. */
  readonly hosts?: readonly string[] | undefined
  /** Stable id of a multi-host or ambiguous file resource; its `file` is the first host. */
  readonly resource?: ResourceId | undefined
  /** Resource path when a host layer holds more than one resource for the key. */
  readonly resourcePath?: string | undefined
}

/** Which layer a message lives in: `global` for resources the whole project reads, `file` for a resource only its host source file reads. */
export type MessageLayer = 'global' | 'file'

/** Embedded resource inside a file, for example a Vue `<i18n>` block. */
export interface ResourceBlock {
  readonly index: number
  /** Range of the block content in the file. */
  readonly range: TextRange
  readonly lang: string | undefined
}

export interface Resource {
  readonly id: ResourceId
  /** Posix path relative to the project root. */
  readonly path: string
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  /** `file` when only its host files read the messages of this resource. Orthogonal to namespace. */
  readonly layer: MessageLayer
  /** The source file that owns a single-host `file` layer resource, such as the `.vue` file of an `<i18n>` block. Undefined for the global layer and a multi-host resource. */
  readonly file: string | undefined
  /** Sorted unique host files of a multi-host `file` layer resource, such as a `src` block several components reference. Undefined for single-host and global resources. */
  readonly hosts: readonly string[] | undefined
  readonly format: string
  readonly block: ResourceBlock | undefined
  /** True for read-only formats and for resources loaded with `execute: true`. */
  readonly readonly: boolean
  /** Id of the locale finder that found the resource. */
  readonly finder: string
  /** Key separator of the resource when it differs from the config's `keySeparator` (from its resource spec). */
  readonly keySeparator?: KeySeparator | undefined
}

/** How far a translation got, as in XLIFF: a value can exist before anyone reviews it. */
export type MessageState = 'translated' | 'needs-review' | 'reviewed'

/** One stored value of one key in one locale. */
export interface Message {
  readonly key: KeyString
  readonly locale: LocaleCode
  readonly value: MessageLeaf
  readonly resource: ResourceId
  /** Property path as stored in the resource (`['a.b']` in a flat file, `['a', 'b']` nested). */
  readonly storedPath: readonly string[]
  /** Ranges in the resource file text (block offsets already added). */
  readonly range: NodeRange | undefined
  /** What the resource says about the message for translators, such as a note or a comment beside it. */
  readonly description?: string | undefined
  /** The translation state the resource records, such as XLIFF `state` or PO `fuzzy`. */
  readonly state?: MessageState | undefined
  /** A display label of the key from the resource, for keys that do not read well, such as hashes. */
  readonly label?: string | undefined
}

export type UsageKind = 'call' | 'selector' | 'accessor' | 'constant' | 'marker'

/** The resolved binding of one translate call: the layer, host files, namespace, key prefix and resource location it reads. */
export interface CallBinding {
  readonly layer: MessageLayer
  readonly file?: string | undefined
  readonly hosts?: readonly string[] | undefined
  readonly namespace?: string | undefined
  readonly keyPrefix?: string | undefined
  readonly resource?: ResourceId | undefined
  readonly block?: number | undefined
}

export interface Usage {
  /** Undefined when the key is fully dynamic. */
  readonly key: KeyString | undefined
  /** The key text as written in code. */
  readonly raw: string
  readonly path: string
  /** Range of the key text only (inside the quotes): the range rename rewrites. */
  readonly range: TextRange
  /** Range of the whole call that holds the key (`t('a', { n })`), when the scanner knows it. */
  readonly expression: TextRange | undefined
  /** Whole call range, including calls whose key is dynamic, for signature help. */
  readonly callRange?: TextRange | undefined
  /** Argument ranges of the call, in source order, for signature help. */
  readonly callArgs?: readonly TextRange[] | undefined
  /** Names of the params the call passes (`t('a', { n })` gives `['n']`); undefined when the scanner cannot tell, as with a spread or a variable. */
  readonly params?: readonly string[] | undefined
  /** Static string values of the params (`t('a', { name: 'Ada' })` gives `{ name: 'Ada' }`). */
  readonly paramValues?: Readonly<Record<string, string>> | undefined
  /** Range of the params object literal, when the call passes one the scanner can read. */
  readonly paramsRange?: TextRange | undefined
  /** Option names the library reads itself from the params object (`CallSpec.params.options`). */
  readonly paramsOptions?: readonly string[] | undefined
  /** The default value written in code (`t('a', 'Default')`), when the scanner knows it. */
  readonly defaultValue?: string | undefined
  /** A description of the message written next to the key in code (`CallSpec.description`), when the scanner knows it. */
  readonly description?: string | undefined
  /** The call takes the whole subtree under the key (`CallSpec.subtree`): the messages below it are used. */
  readonly subtree?: boolean | undefined
  /** `false` when the call does not return the message text (`te` answers a boolean), so the text cannot replace it. */
  readonly text?: boolean | undefined
  readonly scanner: string
  readonly kind: UsageKind
  /** `t(`pages.${id}.title`)` gives 'prefix' with key `pages`. */
  readonly dynamic: false | 'prefix' | 'unknown'
  readonly locale: LocaleCode | undefined
  /** `file` when the translate function came from a composer that reads the messages of its own file. */
  readonly layer: MessageLayer
  /** The source file whose messages a `file` layer usage reads. Usually the file the usage was found in; a preset can bind another host, such as a parent component. */
  readonly file: string | undefined
  /** Namespace that came from a scope or a factory, not from the raw text. */
  readonly scopeNamespace: string | undefined
  /** Key prefix that came from a scope or factory (`keyPrefix`), not from the raw text. */
  readonly scopePrefix: string | undefined
  /** The full resolved binding of the call, including host files and resource/block location when known. */
  readonly binding?: CallBinding | undefined
}

export type Severity = 'error' | 'warning' | 'info' | 'hint'

/** A `set` with `replace: false` is skipped, with a warning, when it would replace other keys or a message on its path. */
export type EditOp
  = | {
    readonly type: 'set'
    readonly key: KeyString
    readonly locale: LocaleCode
    readonly value: MessageLeaf
    /** The source file that owns the message in the file layer. Without it the key is a global one. */
    readonly file?: string | undefined
    /** Exact resource when the layer holds more than one message for the key. */
    readonly resource?: ResourceId | undefined
    readonly replace?: boolean
    /** The value comes from a translator: recorded in the review file as machine-translated. `time` is filled in when planned. */
    readonly machine?: (MachineSource & { readonly time?: string | undefined }) | undefined
  }
  | { readonly type: 'rename', readonly from: KeyString, readonly to: KeyString, readonly usages?: boolean }
  | { readonly type: 'rename-prefix', readonly from: KeyString, readonly to: KeyString, readonly usages?: boolean }
  | {
    readonly type: 'delete'
    readonly key: KeyString
    readonly locales?: 'all' | readonly LocaleCode[]
    readonly file?: string | undefined
    /** Complete host set of a multi-host file resource, so a delete reaches only that resource. */
    readonly hosts?: readonly string[] | undefined
    /** Exact file resource to delete from, when a key lives in more than one resource of a host. */
    readonly resource?: ResourceId | undefined
    /** File-layer resource path plus `hosts` select every locale resource of one block or source. */
    readonly resourcePath?: string | undefined
    /** `global` takes the key out of the shared layer only, leaving a component block with the same spelling alone. */
    readonly layer?: 'global' | undefined
  }
  | { readonly type: 'extract', readonly items: readonly ExtractItem[] }
    /** Re-write resources with the configured sort and indent. */
  | { readonly type: 'format', readonly paths?: readonly string[] }
    /** Adds a comment to the review thread of a message. `id` and `time` are filled in when planned. */
  | {
    readonly type: 'review'
    readonly key: KeyString
    readonly locale: LocaleCode
    /** The source file that owns the message in the file layer. Without it the key is a global one. */
    readonly file?: string | undefined
    readonly review: ReviewType
    readonly text?: string | undefined
    /** The proposed value, required for `suggestion`. */
    readonly suggestion?: string | undefined
    readonly author?: ReviewAuthor | undefined
    readonly id?: string | undefined
    readonly time?: string | undefined
  }
  | { readonly type: 'resolve-review', readonly id: string }
    /** Sets the value of a suggestion and resolves it. */
  | { readonly type: 'apply-suggestion', readonly id: string }
    /** Records that translations are up to date with the current source value. Default: every translated locale. */
  | { readonly type: 'mark-fresh', readonly key: KeyString, readonly locales?: readonly LocaleCode[] | undefined, readonly file?: string | undefined }

export interface ExtractItem {
  readonly path: string
  /** Range of the hard string in the source file, quotes included. */
  readonly range: TextRange
  readonly key: KeyString
  readonly value: string
  /** Replacement text for the range. */
  readonly replacement: string
  /** Lines to add once per file when missing, for example an import. */
  readonly imports?: readonly string[]
  /** The binding of the call the replacement writes: its layer, host files, namespace, key prefix and resource/block. */
  readonly binding?: CallBinding | undefined
}

/**
 * How `x18n check --fix` may apply a fix. `safe` fixes only add, so `--fix` applies them; `unsafe` fixes can lose data, so
 * only `--fix=unsafe` applies them. A fix without a level is offered in the editor and never applied in bulk.
 */
export type FixLevel = 'safe' | 'unsafe'

export interface Fix {
  readonly title: string
  readonly ops: readonly EditOp[]
  readonly level?: FixLevel | undefined
}

export interface Location {
  readonly path: string
  readonly range: TextRange
}

export interface Diagnostic {
  /** Check id, for example 'x18n:missing-translation'. */
  readonly code: string
  readonly severity: Severity
  readonly message: string
  readonly key: KeyString | undefined
  /** The source file that owns the message, when the diagnostic is about a message of the file layer. */
  readonly file?: string | undefined
  /** Exact resource of a multi-host file layer message. */
  readonly resource?: ResourceId | undefined
  readonly locale: LocaleCode | undefined
  readonly location: Location | undefined
  readonly fixes: readonly Fix[]
}

export interface Placeholder {
  readonly syntax: string
  /** Text as written, for example `{name}`. */
  readonly text: string
  /** Name used for comparison across locales, for example `name`. */
  readonly name: string
  readonly range: TextRange
}

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | readonly JsonValue[] | JsonObject
export interface JsonObject {
  readonly [key: string]: JsonValue
}
