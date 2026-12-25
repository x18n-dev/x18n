import process from 'node:process'
import { createLegacyIds, migrateLegacyId } from '@x18n/core'

/** Maps legacy bare built-in ids in CLI option values and warns for each occurrence. */
export function migrateFlagIds(values: readonly string[], ids: readonly string[], flag: string): string[] {
  if (values.length === 0 || ids.length === 0)
    return [...values]
  const legacy = createLegacyIds(ids)
  return values.map((id) => {
    const to = migrateLegacyId(id, legacy)
    if (to === undefined)
      return id
    process.stderr.write(`warning: legacy built-in id "${id}" in ${flag} is deprecated; using "${to}".\n`)
    return to
  })
}
