/** Keep built-in check IDs available to reporters without loading the checks. */
export const prefixedCheckIds = {
  missingKey: 'x18n:missing-key',
  invalidSyntax: 'x18n:invalid-syntax',
  placeholderMismatch: 'x18n:placeholder-mismatch',
  paramMismatch: 'x18n:param-mismatch',
  keyConflict: 'x18n:key-conflict',
  missingTranslation: 'x18n:missing-translation',
  staleTranslation: 'x18n:stale-translation',
  reviewChangesRequested: 'x18n:review-changes-requested',
  emptyTranslation: 'x18n:empty-translation',
  redundantTranslation: 'x18n:redundant-translation',
  unusedKey: 'x18n:unused-key',
  localeCodeConflict: 'x18n:locale-code-conflict',
  requiredLocales: 'x18n:required-locales',
  dynamicKey: 'x18n:dynamic-key',
  identicalToSource: 'x18n:identical-to-source',
  keyStyle: 'x18n:key-style',
  hardString: 'x18n:hard-string',
  glossary: 'x18n:glossary',
  typegenStale: 'x18n:typegen-stale',
} as const

const prefixed = new Set<string>(Object.values(prefixedCheckIds))

/** The page at the bare name belongs to the built-in, even if a plugin uses that name. */
export function checkDocSlug(id: string): string | undefined {
  if (prefixed.has(`x18n:${id}`))
    return undefined
  return prefixed.has(id)
    ? id.slice('x18n:'.length)
    : id
}
