interface SectionRow {
  readonly type: 'section'
  readonly id: string
  readonly key: string
  readonly file: string | undefined
  readonly count: number
}

interface ItemRow<T> {
  readonly type: 'item'
  readonly key: string
  readonly item: T
}

export type LayerRow<T> = SectionRow | ItemRow<T>

/** Rows grouped by layer: the shared layer first, then each file, with the rows of a collapsed layer left out. */
export function layerRows<T>(
  scope: string,
  items: readonly T[],
  fileOf: (item: T) => string | undefined,
  itemKey: (item: T) => string,
  collapsed: ReadonlySet<string>,
): LayerRow<T>[] {
  const groups = new Map<string | undefined, T[]>()
  for (const item of items) {
    const file = fileOf(item)
    const list = groups.get(file) ?? []
    groups.set(file, list)
    list.push(item)
  }
  const ordered = [...groups].sort(([a], [b]) => a === undefined
    ? -1
    : b === undefined
      ? 1
      : a.localeCompare(b))
  const rows: LayerRow<T>[] = []
  for (const [file, list] of ordered) {
    const id = `${scope}:${file ?? ''}`
    rows.push({
      type: 'section',
      id,
      key: `section:${id}`,
      file,
      count: list.length,
    })
    if (collapsed.has(id))
      continue
    for (const item of list) {
      rows.push({
        type: 'item',
        key: itemKey(item),
        item,
      })
    }
  }
  return rows
}
