type MessageNode = string | { readonly [key: string]: MessageNode }

export interface Fixture {
  readonly sourceLocale: string
  readonly locales: readonly string[]
  readonly fallbackLocale?: string | false | undefined
  /** Message tree of each locale, keyed by locale code. */
  readonly messages: Readonly<Record<string, Readonly<Record<string, MessageNode>>>>
}

type ParamValue = string | number | Date

export interface RenderQuery {
  readonly key: string
  readonly locale: string
  readonly params?: Readonly<Record<string, ParamValue>> | undefined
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
  render: (query: RenderQuery) => RenderResult
  /** Whether the runtime finds the key in exactly this locale, without locale fallback. */
  has: (key: string, locale: string) => boolean
}

export type RuntimeFamily = 'vue-i18n' | 'braces' | 'i18next' | 'icu' | 'fluent' | 'polyglot' | 'gravity'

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
  create: (fixture: Fixture) => RuntimeInstance | Promise<RuntimeInstance>
}
