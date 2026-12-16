/** One line of the key sidebar: a key, or a folder of keys in the tree view. */
export interface KeyRowItem {
  /** Unique: the key, or the folder's path prefix. */
  readonly id: string
  readonly label: string
  readonly depth: number
  /** Set when the line is a key itself; a folder that is also a key has both. */
  readonly key: string | undefined
  /** The source file that owns the key, when it belongs to the file layer. */
  readonly file?: string | undefined
  readonly branch: boolean
  readonly open: boolean
}

/** A key to list, with the file that owns it when it belongs to the file layer. */
export interface KeyEntry {
  readonly key: string
  readonly file?: string | undefined
}

interface Node {
  readonly id: string
  readonly label: string
  key: string | undefined
  readonly children: Map<string, Node>
}

/** Ends of the segments of a key: `ns:a.b` gives `ns`, `ns:a`, `ns:a.b`. */
function prefixes(key: string): { id: string, label: string }[] {
  return [
    ...key.matchAll(/[^.:]+/g),
  ].map(m => ({
    id: key.slice(0, m.index + m[0].length),
    label: m[0],
  }))
}

/**
 * Keys as a tree, folders by `.` and `:`; `all` opens every folder, otherwise only those in `open`. A key in `labels`
 * shows its label. A key of the file layer sits under a folder named after the file that owns it, so the same spelling
 * in two layers is two lines.
 */
export function treeRows(keys: readonly (string | KeyEntry)[], open: ReadonlySet<string>, all = false, labels: ReadonlyMap<string, string> = new Map()): KeyRowItem[] {
  const root = new Map<string, Node>()
  const owner = new Map<string, string>()
  for (const entry of keys) {
    const { key, file } = typeof entry === 'string'
      ? { key: entry, file: undefined }
      : entry
    let level = root
    let node: Node | undefined
    if (file !== undefined) {
      const fileNode = level.get(file) ?? {
        id: file,
        label: file,
        key: undefined,
        children: new Map(),
      }
      level.set(file, fileNode)
      level = fileNode.children
      node = fileNode
    }
    for (const { id, label } of prefixes(key)) {
      const scoped = file === undefined
        ? id
        : `${file}\u0000${id}`
      node = level.get(label) ?? {
        id: scoped,
        label,
        key: undefined,
        children: new Map(),
      }
      level.set(label, node)
      level = node.children
    }
    if (node) {
      node.key = key
      if (file !== undefined)
        owner.set(node.id, file)
    }
  }
  const rows: KeyRowItem[] = []
  const labelOf = (node: Node): string => (node.key === undefined
    ? undefined
    : labels.get(node.key)) ?? node.label
  const walk = (level: Map<string, Node>, depth: number): void => {
    for (const node of [
      ...level.values(),
    ].sort((a, b) => labelOf(a).localeCompare(labelOf(b)))) {
      const branch = node.children.size > 0
      const isOpen = all || open.has(node.id)
      rows.push({
        id: node.id,
        label: labelOf(node),
        depth,
        key: node.key,
        ...owner.has(node.id)
          ? {
              file: owner.get(node.id),
            }
          : {},
        branch,
        open: branch && isOpen,
      })
      if (branch && isOpen)
        walk(node.children, depth + 1)
    }
  }
  walk(root, 0)
  return rows
}

/** The folders that hold a key, outermost first. */
export function folderIds(key: string): string[] {
  return prefixes(key).slice(0, -1).map(p => p.id)
}
