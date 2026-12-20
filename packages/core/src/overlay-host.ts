import type { Host } from './types/host'

export interface OverlayHost extends Host {
  /** Shadows the file content, for example with an unsaved editor buffer. */
  readonly setOverlay: (path: string, content: string) => void
  readonly clearOverlay: (path: string) => void
  readonly hasOverlay: (path: string) => boolean
}

/** Wraps a host so open editor buffers shadow the content on disk. */
export function createOverlayHost(base: Host): OverlayHost {
  const overlays = new Map<string, string>()
  const versions = new Map<string, number>()
  const bump = (path: string): number => {
    const next = (versions.get(path) ?? 0) + 1
    versions.set(path, next)
    return next
  }
  return {
    ...base,
    readFile: async path => overlays.get(path) ?? base.readFile(path),
    async writeFile(path, content) {
      const hadOverlay = overlays.has(path)
      const previous = overlays.get(path)
      const version = bump(path)
      // Shadow disk until base.writeFile completes so concurrent reads never see stale pre-write content.
      overlays.set(path, content)
      try {
        await base.writeFile(path, content)
      }
      catch (error) {
        if (versions.get(path) === version) {
          if (hadOverlay)
            overlays.set(path, previous!)
          else
            overlays.delete(path)
        }
        throw error
      }
      if (versions.get(path) === version)
        overlays.delete(path)
    },
    setOverlay: (path, content) => {
      bump(path)
      overlays.set(path, content)
    },
    clearOverlay: (path) => {
      bump(path)
      overlays.delete(path)
    },
    hasOverlay: path => overlays.has(path),
  }
}
