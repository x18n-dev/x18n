export interface KnownDivergence {
  readonly capability: string
  readonly runtime: string
  readonly caseId: string
  readonly reason: string
  readonly issue?: string | undefined
}

const trackingIssue = '#201'

const icuSyntaxRuntimes = [
  'react-intl',
  'svelte-i18n',
  'next-intl',
  'lingui',
  'ember-intl',
  'adonisjs',
]
const i18nextRuntimes = [
  'i18next',
  'react-i18next',
  'svelte-i18next',
  'angular-i18next',
]
const i18nextZeroLocales = ['en', 'fr', 'ja', 'pl', 'ru']

/**
 * Cases where x18n deliberately makes a different static claim than the runtime accepts.
 * A listed case MUST still differ; when the two sides agree, delete the entry.
 */
const knownDivergences: readonly KnownDivergence[] = [
  ...icuSyntaxRuntimes.map(runtime => ({
    capability: 'syntax',
    runtime,
    caseId: 'syntax-icu-bare-closing-brace',
    reason: 'x18n reports a bare closing brace as invalid syntax, while the ICU parser accepts it as literal text.',
    issue: trackingIssue,
  })),
  {
    capability: 'static',
    runtime: 'lingui',
    caseId: 'static-icu-quoted-tag',
    reason: 'x18n treats ICU quoted `<` as a literal, while Lingui keeps the quotes around a tag-like text.',
    issue: trackingIssue,
  },
  {
    capability: 'syntax',
    runtime: 'lingui',
    caseId: 'syntax-icu-plural-without-other',
    reason: 'x18n requires an `other` plural case, while @messageformat/parser accepts a plural without one.',
    issue: trackingIssue,
  },
  ...i18nextRuntimes.flatMap(runtime => i18nextZeroLocales.map(locale => ({
    capability: 'plural',
    runtime,
    caseId: `plural-${runtime}-${locale}`,
    reason: 'i18next selects the optional _zero suffix for count 0 whenever it exists, while x18n reports the CLDR categories of the locale.',
    issue: trackingIssue,
  }))),
]

export function divergenceFor(capability: string, runtime: string, caseId: string): KnownDivergence | undefined {
  return knownDivergences.find(item => item.capability === capability && item.runtime === runtime && item.caseId === caseId)
}
