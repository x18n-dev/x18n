import type { KeyPattern } from '../types/config'
import type { EditOp, KeyString, MessageRef, ResourceId, Usage } from '../types/model'
import type { KeptUnusedKey, Plan, UnusedDeletion, UnusedKeyDeletion, UnusedQuery } from '../types/project'
import { keyMatcher, splitKey } from '../keys'

export interface UnusedDeletionOptions {
  /** `analyze().unusedMessages`: already leaves out keys that static, prefix and derived usages, `keysInUse` and references reach. */
  readonly unused: readonly MessageRef[]
  readonly usages: readonly Usage[]
  readonly namespaced: boolean
  readonly ignoreKeys: readonly KeyPattern[]
  /** The messages of one layer, in locale order. */
  readonly messages: (key: KeyString, file: string | undefined, resource?: ResourceId | undefined, resourcePath?: string | undefined) => readonly { readonly locale: string, readonly path: string }[]
  readonly plan: (ops: readonly EditOp[]) => Plan
}

/**
 * True when a fully dynamic usage (`t(key)`) may reach `key`: the key lies in the usage's scope namespace and under its
 * scope key prefix. Undefined for a usage without a scope, which may reach any key.
 */
function scopeMatcher(usage: Usage, namespaced: boolean): ((key: KeyString) => boolean) | undefined {
  const namespace = namespaced
    ? usage.scopeNamespace
    : undefined
  const prefix = usage.scopePrefix
  if (namespace === undefined && !prefix)
    return undefined
  return (key) => {
    const id = splitKey(key, namespaced)
    if (namespace !== undefined && id.namespace !== namespace)
      return false
    if (!prefix)
      return true
    const path = id.path.join('.')
    return path === prefix || path.startsWith(`${prefix}.`)
  }
}

/** Fully dynamic usages (`t(key)`), split by whether a scope bounds the keys they may reach. */
export interface DynamicReach {
  /** The scoped fully dynamic usages that may reach `key`. */
  readonly reaching: (key: KeyString) => readonly Usage[]
  /** Fully dynamic usages without a scope: they may reach any key. */
  readonly unscoped: readonly Usage[]
}

export function dynamicReach(usages: readonly Usage[], namespaced: boolean): DynamicReach {
  const scoped: { usage: Usage, reaches: (key: KeyString) => boolean }[] = []
  const unscoped: Usage[] = []
  for (const usage of usages) {
    if (usage.dynamic !== 'unknown')
      continue
    const reaches = scopeMatcher(usage, namespaced)
    if (reaches)
      scoped.push({ usage, reaches })
    else
      unscoped.push(usage)
  }
  return {
    reaching: key => scoped.filter(s => s.reaches(key)).map(s => s.usage),
    unscoped,
  }
}

/** The plan warning for deleting unused keys while fully dynamic usages without a scope may reach any key. */
export function unscopedWarning(unscoped: readonly Usage[]): string {
  const files = [
    ...new Set(unscoped.map(usage => usage.path)),
  ].sort()
  const shown = files.length > 5
    ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more files`
    : files.join(', ')
  return `${unscoped.length} usage${unscoped.length === 1
    ? ' has'
    : 's have'} a fully dynamic key (in ${shown}) that may reach any key; list the keys they use in \`usage.keysInUse\` to keep them.`
}

export function planUnusedDeletion(options: UnusedDeletionOptions, query: UnusedQuery = {}): UnusedDeletion {
  const ignored = keyMatcher(options.ignoreKeys)
  const match = query.glob
    ? keyMatcher([query.glob])
    : undefined
  const candidates = [...options.unused]
    .filter(ref => !ignored(ref.key)
      && (match === undefined || match(ref.key))
      && (query.namespace === undefined || splitKey(ref.key, options.namespaced).namespace === query.namespace))
    .sort((a, b) => a.key.localeCompare(b.key) || (a.file ?? '').localeCompare(b.file ?? ''))

  const reach = dynamicReach(options.usages, options.namespaced)
  const keys: UnusedKeyDeletion[] = []
  const kept: KeptUnusedKey[] = []
  for (const ref of candidates) {
    const usages = reach.reaching(ref.key)
    const extra = {
      ...ref.file === undefined
        ? {}
        : { file: ref.file },
      ...ref.hosts === undefined
        ? {}
        : { hosts: ref.hosts },
      ...ref.resource === undefined
        ? {}
        : { resource: ref.resource },
      ...ref.resourcePath === undefined
        ? {}
        : { resourcePath: ref.resourcePath },
    }
    if (usages.length > 0) {
      kept.push({
        key: ref.key,
        ...extra,
        usages,
      })
      continue
    }
    keys.push({
      key: ref.key,
      ...extra,
      messages: options.messages(ref.key, ref.file, ref.resource, ref.resourcePath),
    })
  }

  const plan = options.plan(keys.map(({ key, file, hosts, resourcePath }) => ({
    type: 'delete',
    key,
    ...file === undefined
      ? { layer: 'global' as const }
      : { file },
    ...hosts === undefined
      ? {}
      : { hosts },
    ...resourcePath === undefined
      ? {}
      : { resourcePath },
    locales: 'all',
  })))
  if (reach.unscoped.length === 0 || keys.length === 0)
    return { plan, keys, kept }
  return {
    plan: {
      ...plan,
      warnings: [
        ...plan.warnings,
        unscopedWarning(reach.unscoped),
      ],
    },
    keys,
    kept,
  }
}
