export interface KnownDivergence {
  readonly capability: string
  readonly runtime: string
  readonly caseId: string
  readonly reason: string
  readonly expectedMatches: 'x18n' | 'runtime'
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
    expectedMatches: 'runtime' as const,
    issue: trackingIssue,
  })),
  {
    capability: 'static',
    runtime: 'lingui',
    caseId: 'static-icu-quoted-tag',
    reason: 'x18n treats ICU quoted `<` as a literal, while Lingui keeps the quotes around a tag-like text.',
    expectedMatches: 'x18n',
    issue: trackingIssue,
  },
  {
    capability: 'syntax',
    runtime: 'lingui',
    caseId: 'syntax-icu-plural-without-other',
    reason: 'x18n requires an `other` plural case, while @messageformat/parser accepts a plural without one.',
    expectedMatches: 'x18n',
    issue: trackingIssue,
  },
  {
    capability: 'scope',
    runtime: 'vue-i18n',
    caseId: 'scope-vue-i18n-parent-dynamic-component',
    reason: 'a dynamic component hides the rendered child, so x18n keeps the parent call on the global layer while vue-i18n resolves the parent composer at runtime.',
    expectedMatches: 'runtime',
    issue: '#203',
  },
  {
    capability: 'scope',
    runtime: 'vue-i18n',
    caseId: 'scope-vue-i18n-parent-router-view',
    reason: 'a router view can mount any routed component under a layout, so x18n keeps the parent call on the global layer while vue-i18n resolves the parent composer at runtime.',
    expectedMatches: 'runtime',
    issue: '#203',
  },
  {
    capability: 'scope',
    runtime: 'vue-i18n',
    caseId: 'scope-vue-i18n-parent-runtime-composer',
    reason: 'the composer options are built at runtime, so x18n keeps the parent call on the global layer while vue-i18n reads the literal useScope at runtime.',
    expectedMatches: 'runtime',
    issue: '#203',
  },
  {
    capability: 'scope',
    runtime: 'vue-i18n',
    caseId: 'scope-vue-i18n-parent-mixin',
    reason: 'a mixin can add component setup or i18n options that are not part of the SFC, so x18n keeps the parent call on the global layer while vue-i18n resolves the parent composer at runtime.',
    expectedMatches: 'runtime',
    issue: '#203',
  },
  {
    capability: 'scope',
    runtime: 'vue-i18n',
    caseId: 'scope-same-locale-block-merge',
    reason: 'x18n keeps same-locale component blocks as separate resources and reports overlapping keys, while vue-i18n deep-copies them in order and a later block overrides the earlier value.',
    expectedMatches: 'runtime',
    issue: '#203',
  },
  ...i18nextRuntimes.flatMap(runtime => i18nextZeroLocales.map(locale => ({
    capability: 'plural',
    runtime,
    caseId: `plural-${runtime}-${locale}`,
    reason: 'i18next selects the optional _zero suffix for count 0 whenever it exists, while x18n reports the CLDR categories of the locale.',
    expectedMatches: 'x18n' as const,
    issue: trackingIssue,
  }))),
  {
    capability: 'plural',
    runtime: 'polyglot',
    caseId: 'plural-polyglot-forms',
    reason: 'x18n keeps the raw plural phrase text, while polyglot splits it on `||||` and selects a form from smart_count.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'vue-i18n',
    caseId: 'plural-vue-i18n-pipe-forms',
    reason: 'x18n keeps the raw pipe plural message text, while vue-i18n compiles and selects one plural form at format time.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'laravel-vue-i18n',
    caseId: 'plural-laravel-vue-i18n-pipe-forms',
    reason: 'x18n keeps the raw pipe plural message text, while laravel-vue-i18n transChoice selects one form from the count.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'laravel-vue-i18n',
    caseId: 'plural-laravel-vue-i18n-inline-choice',
    reason: 'x18n keeps the raw conditional plural message text, while laravel-vue-i18n transChoice selects a matching condition by count.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'typesafe-i18n',
    caseId: 'plural-typesafe-i18n-two-forms',
    reason: 'x18n keeps the raw typesafe-i18n plural message text, while typesafe-i18n selects one form from the count at format time.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'typesafe-i18n',
    caseId: 'plural-typesafe-i18n-cldr-forms',
    reason: 'x18n keeps the raw typesafe-i18n plural message text, while typesafe-i18n selects the CLDR category form for the locale and count at format time.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'gravity-ui-i18n',
    caseId: 'plural-gravity-ui-i18n-zero-en',
    reason: 'Gravity UI selects the `zero` plural form for count 0 even when the locale has no zero category, while x18n reports the CLDR categories of the locale.',
    expectedMatches: 'x18n',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'gravity-ui-i18n',
    caseId: 'plural-gravity-ui-i18n-missing-other-many',
    reason: 'Gravity UI falls back to `many` when the selected `other` plural form is absent, while x18n lookup picks the shortest derived form `few`.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'lookup',
    runtime: 'angular-localize',
    caseId: 'lookup-angular-localize-legacy-message-id',
    reason: 'x18n resolves the primary custom message id from metadata, while Angular $localize also falls back to a legacy message id in the metadata block when the primary id is absent.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'keysets',
    runtime: 'gravity-ui-i18n',
    caseId: 'keysets-gravity-ui-i18n-nesting-reference',
    reason: 'x18n keeps a `$t{keyset::key}` nesting reference as literal message text, while Gravity UI resolves it to another keyset at format time.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'lookup',
    runtime: 'polyglot',
    caseId: 'lookup-polyglot-default-option',
    reason: 'x18n reports a missing flat key, while polyglot.t returns the `options._` default text when the key is absent.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'lookup',
    runtime: 'react-intl',
    caseId: 'lookup-react-intl-default-message',
    reason: 'x18n reports a missing flat key, while react-intl formatMessage returns the call defaultMessage when the id is absent.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'static',
    runtime: 'fluent-vue',
    caseId: 'static-fluent-vue-term-reference',
    reason: 'x18n keeps a Fluent term reference as literal message text, while @fluent/bundle resolves the term at format time.',
    expectedMatches: 'runtime',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'next-international',
    caseId: 'plural-next-international-zero',
    reason: 'next-international selects the `#zero` form whenever count is 0 regardless of the locale CLDR categories, while x18n reports the CLDR categories of the locale.',
    expectedMatches: 'x18n',
    issue: trackingIssue,
  },
  {
    capability: 'plural',
    runtime: 'next-international',
    caseId: 'plural-next-international-scoped-other-fallback',
    reason: 'next-international falls back to the unscoped `#other` key when a scoped plural form is missing, while x18n requires the scoped key.',
    expectedMatches: 'x18n',
    issue: trackingIssue,
  },
]

export function divergenceFor(capability: string, runtime: string, caseId: string): KnownDivergence | undefined {
  return knownDivergences.find(item => item.capability === capability && item.runtime === runtime && item.caseId === caseId)
}
