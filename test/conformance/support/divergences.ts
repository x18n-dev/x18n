export interface KnownDivergence {
  readonly capability: string
  readonly runtime: string
  readonly caseId: string
  readonly reason: string
  readonly issue?: string | undefined
}

/**
 * Cases where x18n deliberately makes a different static claim than the runtime accepts.
 * A listed case MUST still differ; when the two sides agree, delete the entry.
 */
const knownDivergences: readonly KnownDivergence[] = [
  {
    capability: 'syntax',
    runtime: 'react-intl',
    caseId: 'syntax-icu-bare-closing-brace',
    reason: 'x18n reports a bare closing brace as invalid syntax, while FormatJS parses it as literal text.',
  },
  {
    capability: 'syntax',
    runtime: 'svelte-i18n',
    caseId: 'syntax-icu-bare-closing-brace',
    reason: 'x18n reports a bare closing brace as invalid syntax, while intl-messageformat parses it as literal text.',
  },
  {
    capability: 'syntax',
    runtime: 'next-intl',
    caseId: 'syntax-icu-bare-closing-brace',
    reason: 'x18n reports a bare closing brace as invalid syntax, while intl-messageformat parses it as literal text.',
  },
  ...['en', 'fr', 'ja', 'pl', 'ru'].map(locale => ({
    capability: 'plural',
    runtime: 'i18next',
    caseId: `plural-i18next-${locale}`,
    reason: 'i18next selects the optional _zero suffix for count 0 whenever it exists, while x18n reports the CLDR categories of the locale.',
  })),
]

export function divergenceFor(capability: string, runtime: string, caseId: string): KnownDivergence | undefined {
  return knownDivergences.find(item => item.capability === capability && item.runtime === runtime && item.caseId === caseId)
}
