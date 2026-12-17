import type { Resource, ResourceId } from './types/model'

/** Complete host set of a file-layer resource: `hosts` for a multi-host resource, else `[file]`; empty for global. */
export function resourceHosts(resource: Pick<Resource, 'file' | 'hosts'>): readonly string[] {
  return resource.hosts ?? (resource.file === undefined
    ? []
    : [resource.file])
}

/** One file-layer resource of a key: its complete host set and stable resource id. */
export interface FileLayer {
  readonly hosts: readonly string[]
  readonly path: string
  readonly resource: ResourceId
}
