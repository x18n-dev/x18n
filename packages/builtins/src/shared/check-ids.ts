/** Keep new check IDs available to reporters without loading the checks. */
export const prefixedCheckIds = {
  requiredLocales: 'x18n:required-locales',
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
