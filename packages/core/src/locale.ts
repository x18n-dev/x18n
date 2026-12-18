import type { LocaleCode, LocaleInfo } from './types/model'

// Region used for the flag when a code has none. Display data only.
const defaultRegions: Readonly<Record<string, string>> = {
  ar: 'SA',
  cs: 'CZ',
  da: 'DK',
  de: 'DE',
  el: 'GR',
  en: 'US',
  es: 'ES',
  fa: 'IR',
  fi: 'FI',
  fr: 'FR',
  he: 'IL',
  hi: 'IN',
  hu: 'HU',
  id: 'ID',
  it: 'IT',
  ja: 'JP',
  ko: 'KR',
  nb: 'NO',
  nl: 'NL',
  pl: 'PL',
  pt: 'PT',
  ro: 'RO',
  ru: 'RU',
  sv: 'SE',
  th: 'TH',
  tr: 'TR',
  uk: 'UA',
  vi: 'VN',
  zh: 'CN',
}

/** The fallback of each locale: from the config map, or for `'auto'` the nearest parent language among `locales`. The source locale has none. */
export function resolveFallbacks(setting: 'auto' | { readonly [locale: string]: string }, locales: readonly LocaleCode[], sourceLocale: LocaleCode): Readonly<Record<LocaleCode, LocaleCode>> {
  if (setting !== 'auto')
    return Object.fromEntries(Object.entries(setting).filter(([locale]) => locale !== sourceLocale))
  const fallbacks: Record<LocaleCode, LocaleCode> = {}
  for (const locale of locales) {
    if (locale === sourceLocale)
      continue
    for (let cut = locale.search(/[-_][^-_]*$/); cut > 0; cut = locale.slice(0, cut).search(/[-_][^-_]*$/)) {
      const parent = locales.find(code => code === locale.slice(0, cut))
      if (parent) {
        fallbacks[locale] = parent
        break
      }
    }
  }
  return fallbacks
}

/** The locales a locale falls back to, nearest first. Stops at a cycle. */
export function fallbackChain(fallbacks: Readonly<Record<LocaleCode, LocaleCode>>, locale: LocaleCode): LocaleCode[] {
  const chain: LocaleCode[] = []
  for (let next = fallbacks[locale]; next !== undefined && next !== locale && !chain.includes(next); next = fallbacks[next])
    chain.push(next)
  return chain
}

const pluralOrder: readonly Intl.LDMLPluralRule[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
]

// Representative integers below 1,000,000 covering CLDR cardinal and ordinal integer rules
// (exact small values, tens, and n % 10, % 100, % 1000 boundaries).
const cldrPluralSamples: readonly number[] = [
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
  16,
  17,
  18,
  19,
  20,
  21,
  22,
  23,
  24,
  40,
  60,
  80,
  100,
  101,
  102,
  103,
  111,
  112,
  113,
  120,
  200,
  800,
  1000,
  1001,
  1002,
  1003,
  1100,
]

let englishDisplayNames: Intl.DisplayNames | null | undefined

/** Shared lazy English language display names, reused across `parseLocaleInfo` and translator prompts. */
export function languageDisplayName(tag: string): string | undefined {
  if (englishDisplayNames === undefined)
    englishDisplayNames = safe(() => new Intl.DisplayNames(['en'], { type: 'language' })) ?? null
  return englishDisplayNames
    ? safe(() => englishDisplayNames!.of(tag))
    : undefined
}

function flagOf(region: string): string | undefined {
  if (!/^[A-Z]{2}$/.test(region))
    return undefined
  return String.fromCodePoint(...[...region].map(c => 0x1F1E6 + c.charCodeAt(0) - 65))
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn()
  }
  catch {
    return undefined
  }
}

/** Lenient display parse of a locale code (`zh_CN`, `pt-BR`, `sr-Latn-RS`). Never changes the code. */
export function parseLocaleInfo(code: LocaleCode): LocaleInfo {
  const parts = code.replace(/_/g, '-').split('-').filter(Boolean)
  const language = parts[0] && /^[a-z]{2,3}$/i.test(parts[0])
    ? parts[0].toLowerCase()
    : undefined
  let script: string | undefined
  let region: string | undefined
  for (const part of parts.slice(1)) {
    if (!script && !region && /^[a-z]{4}$/i.test(part))
      script = part[0]!.toUpperCase() + part.slice(1).toLowerCase()
    else if (!region && /^(?:[a-z]{2}|\d{3})$/i.test(part))
      region = part.toUpperCase()
  }
  const tag = [language, script, region].filter(Boolean).join('-')
  // Traditional Chinese is written mostly in Taiwan, Hong Kong and Macau; a bare `zh-Hant` is not China's.
  const flagRegion = region ?? (language === 'zh' && script === 'Hant'
    ? 'TW'
    : language ? defaultRegions[language] : undefined)
  const flag = flagRegion
    ? flagOf(flagRegion)
    : undefined

  let hasDisplayName = false
  let cachedDisplayName: string | undefined
  let cardinalRules: Intl.PluralRules | null | undefined
  let ordinalRules: Intl.PluralRules | null | undefined
  let supported: boolean | undefined
  let cachedPluralCategories: Intl.LDMLPluralRule[] | undefined
  let cachedOrdinalCategories: Intl.LDMLPluralRule[] | undefined
  let cachedRequiredPluralCategories: Intl.LDMLPluralRule[] | undefined
  let cachedRequiredOrdinalCategories: Intl.LDMLPluralRule[] | undefined

  const getRules = (type: Intl.PluralRuleType): Intl.PluralRules | null => {
    if (!language)
      return null
    if (type === 'cardinal') {
      if (cardinalRules === undefined)
        cardinalRules = safe(() => new Intl.PluralRules(tag, { type })) ?? null
      return cardinalRules
    }
    if (ordinalRules === undefined)
      ordinalRules = safe(() => new Intl.PluralRules(tag, { type })) ?? null
    return ordinalRules
  }

  const isSupported = (): boolean => {
    if (supported === undefined)
      supported = Boolean(language && safe(() => Intl.PluralRules.supportedLocalesOf([tag]).length > 0))
    return supported
  }

  // CLDR order; Node versions disagree on the order `resolvedOptions` returns.
  const categories = (type: Intl.PluralRuleType): Intl.LDMLPluralRule[] => {
    const found = getRules(type)?.resolvedOptions().pluralCategories
    return found
      ? pluralOrder.filter(category => found.includes(category))
      : ['other']
  }

  // Required vs allowed categories, after i18next-cli (MIT), src/utils/plural-rules.ts.
  // Required: `other` and what a whole number below 1,000,000 selects.
  const required = (type: Intl.PluralRuleType): Intl.LDMLPluralRule[] => {
    if (!isSupported())
      return ['other']
    const rules = getRules(type)
    if (!rules)
      return ['other']
    const allowed = rules.resolvedOptions().pluralCategories
    if (allowed.length <= 1)
      return ['other']
    const found = new Set<Intl.LDMLPluralRule>(['other'])
    for (const n of cldrPluralSamples) {
      found.add(rules.select(n))
      if (found.size >= allowed.length)
        break
    }
    return pluralOrder.filter(category => found.has(category))
  }

  return {
    code,
    language,
    region,
    get displayName(): string | undefined {
      if (!hasDisplayName) {
        hasDisplayName = true
        cachedDisplayName = language
          ? languageDisplayName(tag)
          : undefined
      }
      return cachedDisplayName
    },
    flag,
    get pluralCategories(): readonly Intl.LDMLPluralRule[] {
      return cachedPluralCategories ??= categories('cardinal')
    },
    get ordinalCategories(): readonly Intl.LDMLPluralRule[] {
      return cachedOrdinalCategories ??= categories('ordinal')
    },
    get requiredPluralCategories(): readonly Intl.LDMLPluralRule[] {
      return cachedRequiredPluralCategories ??= required('cardinal')
    },
    get requiredOrdinalCategories(): readonly Intl.LDMLPluralRule[] {
      return cachedRequiredOrdinalCategories ??= required('ordinal')
    },
  }
}

/** Codes that differ only in spelling (`zh_CN` and `zh-cn`), the same after a lenient normalization. */
export function localeSpellingKey(code: LocaleCode): string {
  return code.replace(/_/g, '-').toLowerCase()
}
