/** Built-in ids carry the `x18n:` prefix. Capability ids before 1.0 were bare. */
const builtinPrefix = 'x18n:'

/** Exact capability ids of one kind, and the legacy bare ids that map to prefixed built-in ids. */
export interface LegacyIds {
  readonly exact: ReadonlySet<string>
  readonly legacy: ReadonlyMap<string, string>
}

/** Builds the id index of one capability kind for config and CLI migration. */
export function createLegacyIds(ids: Iterable<string>): LegacyIds {
  const exact = new Set<string>()
  const legacy = new Map<string, string>()
  for (const id of ids) {
    exact.add(id)
    if (id.startsWith(builtinPrefix) && id.length > builtinPrefix.length)
      legacy.set(id.slice(builtinPrefix.length), id)
  }
  return { exact, legacy }
}

/**
 * The prefixed built-in id for a legacy bare id, or undefined when the id is already current or unknown.
 * An exact id always wins, so a plugin capability named `missing-key` is not mistaken for `x18n:missing-key`.
 */
export function migrateLegacyId(id: string, ids: LegacyIds): string | undefined {
  if (ids.exact.has(id))
    return undefined
  return ids.legacy.get(id)
}
