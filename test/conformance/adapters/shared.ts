import type { RuntimeAdapter } from './types'

export const MISSING_VALUE = '__x18n_conformance_missing__'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Flat key map of a nested message tree, the shape FormatJS and Lingui accept. */
export function flattenMessages(tree: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (!isRecord(tree))
    return out
  for (const [key, value] of Object.entries(tree)) {
    const id = prefix
      ? `${prefix}.${key}`
      : key
    if (typeof value === 'string')
      out[id] = value
    else if (isRecord(value))
      flattenMessages(value, id, out)
  }
  return out
}

/** Another preset that shares a runtime package and the same message behavior. */
export function aliasPreset(base: RuntimeAdapter, preset: string): RuntimeAdapter {
  return {
    ...base,
    id: preset,
    preset,
  }
}
