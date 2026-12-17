import type { LocaleCode, Resource, ResourceId } from './types/model'

export interface ResourceIdentity {
  readonly path: string
  readonly block?: Resource['block'] | undefined
  readonly locale: LocaleCode
  readonly namespace: string | undefined
}

function escapeResourceIdPart(value: string): string {
  return value.replace(/[%#@:]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function decodeResourceIdPart(value: string): string {
  return value.replace(/%(25|23|40|3A)/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/** Stable id over path, optional block index, locale and namespace with no ambiguous delimiter. */
export function resourceIdOf(candidate: ResourceIdentity): ResourceId {
  const block = candidate.block
    ? `#${candidate.block.index}`
    : ''
  const namespace = candidate.namespace === undefined
    ? ''
    : `:${escapeResourceIdPart(candidate.namespace)}`
  return `${escapeResourceIdPart(candidate.path)}${block}@${escapeResourceIdPart(candidate.locale)}${namespace}`
}

/** Human-readable file location for display, without locale or namespace. */
export function displayResourcePath(candidate: Pick<ResourceIdentity, 'path' | 'block'>): string {
  return candidate.block
    ? `${candidate.path}#${candidate.block.index}`
    : candidate.path
}

/** File location of a resource id, for display when the Resource is not at hand. */
export function displayResourceId(id: ResourceId): string {
  const at = id.lastIndexOf('@')
  const pathAndBlock = at === -1
    ? id
    : id.slice(0, at)
  const hash = pathAndBlock.lastIndexOf('#')
  const encodedPath = hash === -1
    ? pathAndBlock
    : pathAndBlock.slice(0, hash)
  const block = hash === -1
    ? ''
    : pathAndBlock.slice(hash)
  return `${decodeResourceIdPart(encodedPath)}${block}`
}
