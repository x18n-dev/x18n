/** Built-in capability ids reserve the `x18n:` prefix, so plugin ids never collide with them. */
const builtinPrefix = 'x18n:'

/** A built-in capability id from its bare name. */
export function builtinId(id: string): string {
  return `${builtinPrefix}${id}`
}

/** The bare name of a capability id, with the built-in prefix removed when present. */
export function bareId(id: string): string {
  return id.startsWith(builtinPrefix)
    ? id.slice(builtinPrefix.length)
    : id
}
