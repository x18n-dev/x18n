import type { UserConfig } from '@x18n/core'

type MessageNode = string | { readonly [key: string]: MessageNode }

type LocaleMessages = Readonly<Record<string, Readonly<Record<string, MessageNode>>>>
type LocaleMessageGroups = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, MessageNode>>>>>>

/** Static fixture data or a loader that resolves the data for a fixture resource. */
export type FixtureSource<T> = T | (() => T | Promise<T>)

interface FixtureBase {
  readonly sourceLocale: string
  readonly locales: readonly string[]
  readonly fallbackLocale?: string | false | undefined
  /** x18n config overrides for the fixture project. */
  readonly config?: Omit<UserConfig, 'sourceLocale' | 'locales' | 'presets'> | undefined
  /** Extra files for the fixture project, merged over the generated locale files. */
  readonly files?: Readonly<Record<string, string>> | undefined
}

export interface Fixture extends FixtureBase {
  /** Message tree of each locale for the default namespace, root route chunk or default keyset. */
  readonly messages: FixtureSource<LocaleMessages>
  /** Named namespaces per locale, keyed by locale and namespace. */
  readonly namespaces?: FixtureSource<LocaleMessageGroups> | undefined
  /** Named keysets per locale, keyed by locale and keyset. */
  readonly keysets?: FixtureSource<LocaleMessageGroups> | undefined
  /** Route chunks per locale, keyed by locale and route. The `index` chunk is the root. */
  readonly routes?: FixtureSource<LocaleMessageGroups> | undefined
}

/** Fixture with async resource loaders resolved. Adapters receive steady resource data. */
export interface ResolvedFixture extends FixtureBase {
  readonly messages: LocaleMessages
  readonly namespaces?: LocaleMessageGroups | undefined
  readonly keysets?: LocaleMessageGroups | undefined
  readonly routes?: LocaleMessageGroups | undefined
}

type ParamValue = string | number | Date

export interface LookupOptions {
  /** Namespace selected by the call, for runtimes with namespace containers. */
  readonly namespace?: string | undefined
  /** Keyset selected by the call, for runtimes with keyset containers. */
  readonly keyset?: string | undefined
  /** Route chunk selected by the call, for runtimes with route-scoped chunks. */
  readonly route?: string | undefined
  /** Scope prefix selected by the call, for runtimes with flat scope prefixes. */
  readonly scope?: string | undefined
  /** Key prefix applied to the lookup, for runtime factories with a fixed prefix. */
  readonly keyPrefix?: string | undefined
}

export interface RenderQuery extends LookupOptions {
  readonly key: string
  readonly locale: string
  readonly params?: Readonly<Record<string, ParamValue>> | undefined
  /** Select the ordinal plural category, for runtimes with ordinal suffixes. */
  readonly ordinal?: boolean | undefined
  /** Use the runtime's separate plural-choice call when it exposes one (for example laravel-vue-i18n transChoice). */
  readonly choice?: boolean | undefined
  /** Fallback text used by a runtime when the key is missing. */
  readonly defaultMessage?: string | undefined
  /** Source template that carries runtime message metadata when it differs from the lookup key. */
  readonly template?: string | undefined
}

export interface RenderResult {
  readonly text: string
  readonly missing: boolean
  readonly error?: string | undefined
}

export interface ParseObservation {
  /** Unique placeholder names in source order, or omitted when the runtime does not expose them. */
  readonly placeholders?: readonly string[] | undefined
  /** Whether the runtime accepts the message, or omitted when it has no compile-time validator. */
  readonly valid?: boolean | undefined
}

export interface RuntimeInstance {
  render: (query: RenderQuery) => RenderResult | Promise<RenderResult>
  /** Whether the runtime finds the key in exactly this locale, without locale fallback. */
  has: (key: string, locale: string, options?: LookupOptions) => boolean | Promise<boolean>
  /** Resolves when asynchronous resource loading has finished and the runtime is at steady state. */
  readonly ready?: Promise<void> | undefined
}

export type RuntimeFamily = 'vue-i18n' | 'braces' | 'i18next' | 'icu' | 'fluent' | 'polyglot' | 'gravity' | 'colon' | 'angular'

export interface RuntimeAdapter {
  readonly id: string
  readonly family: RuntimeFamily
  readonly packageName: string
  readonly preset: string
  readonly version: string
  /** Placeholder syntaxes of x18n that describe this runtime's interpolation. */
  readonly placeholderSyntaxIds: readonly string[]
  readonly supportsLocaleFallback: boolean
  readonly supportsSyntaxValidation: boolean
  readonly supportsPluralCategories: boolean
  parseMessage: (message: string, locale: string) => ParseObservation
  create: (fixture: ResolvedFixture) => RuntimeInstance | Promise<RuntimeInstance>
}
