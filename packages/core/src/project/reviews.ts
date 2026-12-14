import type { KeyString, LocaleCode, MessageLeaf } from '../types/model'
import type { MachineRecord, ReviewComment, ReviewData, ReviewFilter, ReviewLayer, ReviewState, ReviewThread, ThreadComment } from '../types/review'
import { hashText } from '../text'

export const noReviews: ReviewData = { threads: {}, sources: {}, machine: {} }

/** What a review compares: message values as text. */
export function valueText(value: MessageLeaf): string {
  return value === null
    ? ''
    : String(value)
}

/** The hash recorded for a machine-translated value in `machine`. */
export function valueHash(value: MessageLeaf): string {
  return hashText(valueText(value))
}

/**
 * The machine record of a message while it holds: the current value is the one the translator wrote,
 * and no open approval approved it.
 */
const emptyLayer: ReviewLayer = { threads: {}, sources: {} }

/** The sections of one layer: the global messages, or those a source file owns. */
export function reviewLayer(data: ReviewData, file: string | undefined): ReviewLayer {
  return file === undefined
    ? data
    : data.files?.[file] ?? emptyLayer
}

/** The same data with one layer replaced. */
function withLayer(data: ReviewData, file: string | undefined, layer: ReviewLayer): ReviewData {
  return file === undefined
    ? {
        ...data,
        ...layer,
      }
    : {
        ...data,
        files: {
          ...data.files,
          [file]: layer,
        },
      }
}

export function machineOf(data: ReviewData, key: KeyString, locale: LocaleCode, current: MessageLeaf | undefined, file?: string): MachineRecord | undefined {
  const layer = reviewLayer(data, file)
  const record = layer.machine?.[key]?.[locale]
  if (!record || current === undefined || record.value !== valueHash(current))
    return undefined
  const text = valueText(current)
  const approved = (layer.threads[key]?.[locale] ?? []).some(c => c.type === 'approve' && !c.resolved && c.value === text)
  return approved
    ? undefined
    : record
}

/** The hash recorded for a source value in `sources`. */
export function sourceHash(value: MessageLeaf): string {
  return hashText(JSON.stringify(value))
}

function reviewState(comments: readonly ThreadComment[]): ReviewState | undefined {
  const open = comments.filter(comment => !comment.resolved)
  const decisive = open.findLast(comment => comment.type === 'approve' || comment.type === 'request-change')
  if (decisive) {
    return decisive.type === 'request-change'
      ? 'changes-requested'
      : decisive.stale
        ? 'stale-approval'
        : 'approved'
  }
  if (open.some(comment => comment.type === 'suggestion'))
    return 'suggested'
  return open.length > 0
    ? 'commented'
    : undefined
}

/** A short random id that `taken` does not know. */
export function reviewId(taken: (id: string) => boolean): string {
  let id: string
  do
    id = Math.random().toString(36).slice(2, 8)
  while (id.length < 6 || taken(id))
  return id
}

function byCode(a: string, b: string): number {
  return a < b
    ? -1
    : a > b
      ? 1
      : 0
}

/** Threads in key order, then in the order of `locales`, then any other locale. */
export function listThreads(data: ReviewData, filter: ReviewFilter, locales: readonly LocaleCode[], current: (key: KeyString, locale: LocaleCode) => MessageLeaf | undefined): ReviewThread[] {
  const rank = (locale: LocaleCode): number => {
    const i = locales.indexOf(locale)
    return i < 0
      ? locales.length
      : i
  }
  const out: ReviewThread[] = []
  // Without a file and without a key, every layer is listed, so a caller sees the whole review file at once.
  const layers: readonly (readonly [string | undefined, ReviewLayer])[] = filter.file !== undefined
    ? [
        [
          filter.file,
          reviewLayer(data, filter.file),
        ],
      ]
    : filter.key === undefined
      ? [
          [undefined, data],
          ...Object.entries(data.files ?? {}),
        ]
      : [
          [undefined, data],
        ]
  for (const [file, layer] of layers)
    out.push(...layerThreads(layer, file, filter, locales, rank, current))
  return out
}

function layerThreads(layer: ReviewLayer, file: string | undefined, filter: ReviewFilter, locales: readonly LocaleCode[], rank: (locale: LocaleCode) => number, current: (key: KeyString, locale: LocaleCode) => MessageLeaf | undefined): ReviewThread[] {
  const out: ReviewThread[] = []
  const keys = filter.key === undefined
    ? Object.keys(layer.threads).sort(byCode)
    : [filter.key]
  for (const key of keys) {
    const byLocale = layer.threads[key] ?? {}
    const codes = Object.keys(byLocale)
      .filter(locale => filter.locale === undefined || locale === filter.locale)
      .sort((a, b) => rank(a) - rank(b) || byCode(a, b))
    for (const locale of codes) {
      const value = current(key, locale)
      const comments = byLocale[locale]!
        .filter(comment => !filter.open || !comment.resolved)
        .map((comment): ThreadComment => ({
          ...comment,
          stale: comment.type === 'approve' && comment.value !== undefined && value !== undefined && valueText(value) !== comment.value,
        }))
      if (comments.length > 0) {
        out.push({
          key,
          ...file === undefined
            ? {}
            : { file },
          locale,
          comments,
          state: reviewState(comments),
        })
      }
    }
  }
  return out
}

export function findReview(data: ReviewData, id: string): { key: KeyString, file: string | undefined, locale: LocaleCode, comment: ReviewComment } | undefined {
  for (const [file, layer] of [
    [undefined, data],
    ...Object.entries(data.files ?? {}),
  ] as const) {
    for (const [key, byLocale] of Object.entries(layer.threads)) {
      for (const [locale, comments] of Object.entries(byLocale)) {
        const comment = comments.find(c => c.id === id)
        if (comment)
          return { key, file, locale, comment }
      }
    }
  }
  return undefined
}

interface Section<T> { readonly [key: KeyString]: { readonly [locale: LocaleCode]: T } }

function sortSection<T>(section: Section<T>): Section<T> {
  return Object.fromEntries(Object.entries(section)
    .filter(([, byLocale]) => Object.keys(byLocale).length > 0)
    .sort(([a], [b]) => byCode(a, b))
    .map(([key, byLocale]) => [
      key,
      Object.fromEntries(Object.entries(byLocale).sort(([a], [b]) => byCode(a, b))),
    ]))
}

/** Sorted keys and locales, so edits from two branches merge well. */
export function sortReviews(data: ReviewData): ReviewData {
  const sorted = (layer: ReviewLayer): ReviewLayer => ({
    threads: sortSection(layer.threads),
    sources: sortSection(layer.sources),
    machine: sortSection(layer.machine ?? {}),
  })
  const files = data.files === undefined
    ? undefined
    : Object.fromEntries(Object.entries(data.files)
        .sort(([a], [b]) => byCode(a, b))
        .map(([file, layer]) => [
          file,
          sorted(layer),
        ]))
  return {
    ...sorted(data),
    ...files === undefined
      ? {}
      : { files },
  }
}

function rekey<T>(section: Section<T>, from: KeyString, to: KeyString): Section<T> {
  const { [from]: entry, ...rest } = section
  return entry
    ? { ...rest, [to]: entry }
    : section
}

function without<T>(section: Section<T>, key: KeyString, locales: 'all' | readonly LocaleCode[]): Section<T> {
  const { [key]: byLocale, ...rest } = section
  if (!byLocale || locales === 'all')
    return rest
  return {
    ...rest,
    [key]: Object.fromEntries(Object.entries(byLocale).filter(([locale]) => !locales.includes(locale))),
  }
}

/** Review data being changed by an edit plan. */
export class ReviewDraft {
  changed = false

  constructor(public data: ReviewData) {}

  private update(next: ReviewData): void {
    this.changed = true
    this.data = next
  }

  /** Replace one layer: the global one, or the one a source file owns. */
  private set(file: string | undefined, layer: ReviewLayer): void {
    this.update(withLayer(this.data, file, layer))
  }

  private thread(key: KeyString, locale: LocaleCode, comments: readonly ReviewComment[], file?: string): void {
    const layer = reviewLayer(this.data, file)
    this.set(file, {
      ...layer,
      threads: {
        ...layer.threads,
        [key]: { ...layer.threads[key], [locale]: comments },
      },
    })
  }

  add(key: KeyString, locale: LocaleCode, comment: ReviewComment, file?: string): void {
    this.thread(key, locale, [
      ...reviewLayer(this.data, file).threads[key]?.[locale] ?? [],
      comment,
    ], file)
  }

  resolve(id: string): void {
    const found = findReview(this.data, id)
    if (found) {
      this.thread(found.key, found.locale, reviewLayer(this.data, found.file).threads[found.key]![found.locale]!.map(c => c.id === id
        ? { ...c, resolved: true }
        : c), found.file)
    }
  }

  record(key: KeyString, locale: LocaleCode, hash: string, file?: string): void {
    const layer = reviewLayer(this.data, file)
    if (layer.sources[key]?.[locale] !== hash) {
      this.set(file, {
        ...layer,
        sources: {
          ...layer.sources,
          [key]: { ...layer.sources[key], [locale]: hash },
        },
      })
    }
  }

  recordMachine(key: KeyString, locale: LocaleCode, record: MachineRecord, file?: string): void {
    const layer = reviewLayer(this.data, file)
    const machine = layer.machine ?? {}
    this.set(file, {
      ...layer,
      machine: {
        ...machine,
        [key]: { ...machine[key], [locale]: record },
      },
    })
  }

  /** Threads and records follow a renamed key, inside the same layer. */
  move(from: KeyString, to: KeyString, file?: string): void {
    const layer = reviewLayer(this.data, file)
    const machine = layer.machine ?? {}
    if (layer.threads[from] || layer.sources[from] || machine[from]) {
      this.set(file, {
        threads: rekey(layer.threads, from, to),
        sources: rekey(layer.sources, from, to),
        machine: rekey(machine, from, to),
      })
    }
  }

  remove(key: KeyString, locales: 'all' | readonly LocaleCode[], file?: string): void {
    const layer = reviewLayer(this.data, file)
    const machine = layer.machine ?? {}
    if (layer.threads[key] || layer.sources[key] || machine[key]) {
      this.set(file, {
        threads: without(layer.threads, key, locales),
        sources: without(layer.sources, key, locales),
        machine: without(machine, key, locales),
      })
    }
  }
}
