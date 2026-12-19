import type { ResolvedConfig } from './types/config'
import type { LocaleCode } from './types/model'
import type { MessageResolver, ResolutionContext, ResolutionQuery, ResolutionStep } from './types/plugin'
import { fallbackChain } from './locale'

interface ResolutionState {
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  readonly fallbacks: Readonly<Record<LocaleCode, LocaleCode>>
  readonly namespaced: boolean
}

interface ResolutionOptions {
  readonly config: ResolvedConfig
  readonly resolvers: readonly MessageResolver[]
  readonly state: () => ResolutionState
}

/** The chain a project without a preset resolver walks: each layer through the locale fallback chain, the file layer first. */
function defaultResolution(query: ResolutionQuery, ctx: ResolutionContext): readonly ResolutionStep[] {
  const locales = ctx.localeChain(query.locale)
  if (query.layer === 'file' && query.file !== undefined) {
    return [
      ...locales.map(locale => ({
        layer: 'file' as const,
        locale,
        file: query.file,
      })),
      ...locales.map(locale => ({
        layer: 'global' as const,
        locale,
      })),
    ]
  }
  return locales.map(locale => ({
    layer: 'global' as const,
    locale,
  }))
}

export function createResolution(options: ResolutionOptions): (query: ResolutionQuery) => readonly ResolutionStep[] {
  let cachedFallbacks: Readonly<Record<LocaleCode, LocaleCode>> | undefined
  const chains = new Map<LocaleCode, readonly LocaleCode[]>()
  return (query) => {
    const state = options.state()
    if (state.fallbacks !== cachedFallbacks) {
      cachedFallbacks = state.fallbacks
      chains.clear()
    }
    const localeChain = (locale: LocaleCode): readonly LocaleCode[] => {
      let chain = chains.get(locale)
      if (!chain) {
        chain = [
          locale,
          ...fallbackChain(state.fallbacks, locale),
        ]
        chains.set(locale, chain)
      }
      return chain
    }
    const ctx: ResolutionContext = {
      sourceLocale: state.sourceLocale,
      locales: state.locales,
      localeChain,
      namespace: options.config.namespace,
      namespaced: state.namespaced,
    }
    for (const resolver of options.resolvers) {
      const steps = resolver(query, ctx)
      if (steps !== undefined)
        return steps
    }
    return defaultResolution(query, ctx)
  }
}
