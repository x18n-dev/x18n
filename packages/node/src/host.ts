import type { CacheStore, Disposable, FileEvent, Host, Logger, ReviewAuthor } from '@x18n/core'
import type { Ignore } from 'ignore'
import type { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { deserialize, serialize } from 'node:v8'
import { globToRegExp, hashText, pathMatcher } from '@x18n/core'
import { glob } from 'tinyglobby'
import { executeFile } from './config'

export interface NodeHostOptions {
  /** Directory of the persistent cache, or false to disable it. Default `node_modules/.cache/x18n` under the root. */
  readonly cacheDir?: string | false | undefined
  readonly logger?: Logger | undefined
}

export interface NodeHost extends Host {
  /** Writes the persistent cache to disk. */
  readonly flush: () => Promise<void>
}

interface TreeSnapshot {
  readonly files: readonly string[]
  readonly gitignores: readonly string[]
}

/** Internal handle used by `loadWorkspace` to share one directory walk across preset detection, resource discovery and source scanning. */
const treeCacheControl = new WeakMap<NodeHost, { begin: () => void, end: () => void, invalidate: () => void }>()

export function beginWorkspaceLoad(host: NodeHost): void {
  treeCacheControl.get(host)?.begin()
}

export function endWorkspaceLoad(host: NodeHost): void {
  treeCacheControl.get(host)?.end()
}

function toPosix(path: string): string {
  return sep === '\\'
    ? path.replace(/\\/g, '/')
    : path
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'EISDIR')
}

function readTextSync(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  }
  catch (error) {
    if (isNotFound(error))
      return undefined
    throw error
  }
}

export const stderrLogger: Logger = {
  info: message => process.stderr.write(`${message}\n`),
  warn: message => process.stderr.write(`warning: ${message}\n`),
  error: message => process.stderr.write(`error: ${message}\n`),
}

/** The directory holding `.git`, at or above `start`. */
export function findGitRoot(start: string): string | undefined {
  let dir = resolve(start)
  while (true) {
    if (existsSync(join(dir, '.git')))
      return dir
    const parent = dirname(dir)
    if (parent === dir)
      return undefined
    dir = parent
  }
}

function walkTree(root: string): TreeSnapshot {
  const files: string[] = []
  const gitignores: string[] = []
  const walk = (dir: string, rel: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      const name = entry.name
      if (name === 'node_modules' || name === '.git')
        continue
      if (name === '.gitignore') {
        if (rel)
          gitignores.push(`${rel}/.gitignore`)
        continue
      }
      if (name.charCodeAt(0) === 46 /* '.' */)
        continue
      const p = rel
        ? `${rel}/${name}`
        : name
      if (entry.isDirectory())
        walk(join(dir, name), p)
      else if (entry.isFile())
        files.push(p)
    }
  }
  walk(root, '')
  files.sort()
  return { files, gitignores }
}

/** True when `patterns` can be answered directly from `walkTree` (no negations, no dot segments, no `..`, no `node_modules`). */
function canUseFastGlob(patterns: readonly string[], ignoreList: readonly string[], root: string): boolean {
  if (patterns.length === 0)
    return true
  for (const pattern of patterns) {
    if (pattern.startsWith('!') || pattern.includes('..') || pattern.includes('node_modules'))
      return false
    // Explicit dot-prefixed segment like `.vscode/...` or `**/.foo`
    if (pattern.startsWith('.') || pattern.includes('/.'))
      return false
  }
  // If `node_modules` exists and the caller did NOT ignore it, let tinyglobby handle it.
  if (existsSync(join(root, 'node_modules')) && !ignoreList.some(p => p.includes('node_modules')))
    return false
  return true
}

function compilePatternMatcher(patterns: readonly string[]): (path: string) => boolean {
  if (patterns.length === 1 && (patterns[0] === '**/*' || patterns[0] === '**'))
    return () => true
  const regexes = patterns.map(p => globToRegExp(p.replace(/^\.\//, '')))
  if (regexes.length === 1) {
    const re = regexes[0]!
    return path => re.test(path)
  }
  return path => regexes.some(re => re.test(path))
}

/** Every `.gitignore` that applies under `root`: the ones above it up to the git root, and nested ones. */
async function loadGitignore(root: string, nestedGitignores?: readonly string[]): Promise<((path: string) => boolean) | undefined> {
  const rawRules: { base: string, text: string }[] = []
  const gitRoot = findGitRoot(root) ?? root
  const add = (dir: string): void => {
    const text = readTextSync(join(dir, '.gitignore'))
    if (text !== undefined)
      rawRules.push({ base: dir, text })
  }
  let dir = root
  const chain: string[] = []
  while (dir.startsWith(gitRoot)) {
    chain.push(dir)
    if (dir === gitRoot)
      break
    dir = dirname(dir)
  }
  for (const item of chain.reverse())
    add(item)
  const nested = nestedGitignores ?? await glob(['**/.gitignore'], {
    cwd: root,
    ignore: ['**/node_modules/**', '.gitignore'],
    dot: true,
  })
  for (const file of nested)
    add(join(root, dirname(file)))
  if (rawRules.length === 0)
    return undefined
  const { default: ignore } = await import('ignore')
  const rules: { base: string, ig: Ignore }[] = rawRules.map(({ base, text }) => ({
    base,
    ig: ignore().add(text),
  }))
  return (path) => {
    const absolute = join(root, path)
    return rules.some(({ base, ig }) => {
      const rel = toPosix(relative(base, absolute))
      return rel !== '' && !rel.startsWith('..') && ig.ignores(rel)
    })
  }
}

function gitConfig(cwd: string, key: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', ['config', key], { cwd, encoding: 'utf8' }, (error, stdout) => {
      resolve(error
        ? undefined
        : stdout.trim() || undefined)
    })
  })
}

/** The git `user.name` and `user.email`, or undefined without git or a configured user. */
async function gitIdentity(cwd: string): Promise<ReviewAuthor | undefined> {
  const [name, email] = await Promise.all([
    gitConfig(cwd, 'user.name'),
    gitConfig(cwd, 'user.email'),
  ])
  return name === undefined && email === undefined
    ? undefined
    : {
        ...name !== undefined && { name },
        ...email !== undefined && { email },
      }
}

const CACHE_VERSION = 3
const CACHE_FILE_NAME = `cache.v${CACHE_VERSION}`
/** Coarse-timestamp / git-checkout guard: fall back to reading if modified within the last second. */
const STAT_SAFETY_WINDOW_MS = 1000

interface FileStatMeta {
  readonly mtimeMs: number
  readonly size: number
}

function readStatSync(file: string): FileStatMeta | undefined {
  try {
    const info = statSync(file)
    return info.isFile()
      ? { mtimeMs: info.mtimeMs, size: info.size }
      : undefined
  }
  catch (error) {
    if (isNotFound(error))
      return undefined
    throw error
  }
}

function statMatches(current: FileStatMeta | undefined, cached: FileStatMeta | undefined, observedAt: number): boolean {
  if (!current || !cached)
    return false
  if (current.mtimeMs !== cached.mtimeMs || current.size !== cached.size)
    return false
  return observedAt - current.mtimeMs >= STAT_SAFETY_WINDOW_MS
}

function parseCacheBuffer(buf: Buffer): Map<string, string> {
  try {
    const data: unknown = deserialize(buf)
    if (Array.isArray(data) && data[0] === CACHE_VERSION && data[1] instanceof Map)
      return data[1] as Map<string, string>
  }
  catch {
    // Corrupt or incompatible cache file: ignore and rebuild on next flush.
  }
  return new Map<string, string>()
}

function serializeCacheBuffer(entries: ReadonlyMap<string, string>): Buffer {
  return serialize([CACHE_VERSION, entries])
}

/**
 * A persistent cache stored as a versioned `node:v8` binary file. A flush skips disk I/O when nothing changed,
 * merges into the file as it is on disk when another process may have written since load, and `prune` drops
 * stale entries in a rebuilt namespace only when at least one actually exists.
 */
function createFileCache(dir: string): CacheStore & { flush: () => Promise<void> } {
  const file = join(dir, CACHE_FILE_NAME)
  let stored: Map<string, string> | undefined
  let storedStat: FileStatMeta | undefined
  let storedObservedAt = 0
  const used = new Set<string>()
  const written = new Map<string, string>()
  const writtenSeq = new Map<string, number>()
  const pruned = new Map<string, number>()
  let seq = 0
  let dirty = false
  let flushing: Promise<void> | undefined
  const readDisk = (): { entries: Map<string, string>, stat: FileStatMeta | undefined, observedAt: number } => {
    const observedAt = Date.now()
    try {
      const stat = readStatSync(file)
      if (!stat) {
        return {
          entries: new Map<string, string>(),
          stat: undefined,
          observedAt,
        }
      }
      const buf = readFileSync(file)
      return {
        entries: parseCacheBuffer(buf),
        stat,
        observedAt,
      }
    }
    catch (error) {
      if (isNotFound(error)) {
        return {
          entries: new Map<string, string>(),
          stat: undefined,
          observedAt,
        }
      }
      throw error
    }
  }
  // One read for every `get`.
  const load = (): Map<string, string> => {
    if (!stored) {
      const disk = readDisk()
      stored = disk.entries
      storedStat = disk.stat
      storedObservedAt = disk.observedAt
    }
    return stored
  }
  const readBase = (): { entries: Map<string, string>, stat: FileStatMeta | undefined, observedAt: number } => {
    const diskStat = readStatSync(file)
    if (stored && diskStat && statMatches(diskStat, storedStat, storedObservedAt)) {
      return {
        entries: new Map(stored),
        stat: diskStat,
        observedAt: storedObservedAt,
      }
    }
    if (!diskStat) {
      return {
        entries: new Map<string, string>(),
        stat: undefined,
        observedAt: Date.now(),
      }
    }
    // Merged into a fresh read: another command can have written since this one started.
    return readDisk()
  }

  const applyBatch = (merged: Map<string, string>, snapWritten: ReadonlyMap<string, string>, snapPruned: readonly string[]): boolean => {
    let changed = false
    if (snapPruned.length > 0) {
      for (const key of merged.keys()) {
        if (!used.has(key) && snapPruned.some(prefix => key.startsWith(prefix))) {
          merged.delete(key)
          changed = true
        }
      }
    }
    for (const [key, value] of snapWritten) {
      if (merged.get(key) !== value) {
        merged.set(key, value)
        changed = true
      }
    }
    return changed
  }

  const clearFlushed = (snapWritten: ReadonlyMap<string, string>, snapPruned: readonly string[], flushSeq: number): boolean => {
    for (const key of snapWritten.keys()) {
      if ((writtenSeq.get(key) ?? 0) <= flushSeq) {
        written.delete(key)
        writtenSeq.delete(key)
      }
    }
    // A prune is spent by the flush that applied it, so a later flush keeps what another process wrote meanwhile.
    for (const prefix of snapPruned) {
      if ((pruned.get(prefix) ?? 0) <= flushSeq)
        pruned.delete(prefix)
    }
    return written.size > 0 || pruned.size > 0
  }

  const drain = async (): Promise<void> => {
    while (dirty) {
      const flushSeq = seq
      const snapWritten = new Map(written)
      const snapPruned = [
        ...pruned.keys(),
      ]
      const base = readBase()
      const merged = base.entries
      storedStat = base.stat
      storedObservedAt = base.observedAt
      if (applyBatch(merged, snapWritten, snapPruned)) {
        await mkdir(dir, { recursive: true })
        await writeFile(file, serializeCacheBuffer(merged))
        storedStat = readStatSync(file)
        storedObservedAt = Date.now()
      }
      stored = merged
      dirty = clearFlushed(snapWritten, snapPruned, flushSeq)
    }
  }

  return {
    async get(key) {
      if (written.has(key)) {
        used.add(key)
        return written.get(key)
      }
      const value = load().get(key)
      if (value !== undefined)
        used.add(key)
      return value
    },
    async set(key, value) {
      used.add(key)
      if (written.get(key) === value)
        return
      if (!written.has(key) && load().get(key) === value)
        return
      written.set(key, value)
      writtenSeq.set(key, ++seq)
      dirty = true
    },
    async prune(prefix) {
      const current = load()
      let hasStale = false
      for (const key of current.keys()) {
        if (key.startsWith(prefix) && !used.has(key)) {
          hasStale = true
          break
        }
      }
      if (!hasStale)
        return
      pruned.set(prefix, ++seq)
      dirty = true
    },
    async flush() {
      const pending = (): boolean => dirty || flushing !== undefined
      while (pending()) {
        flushing ??= drain().finally(() => {
          flushing = undefined
        })
        await flushing
      }
    },
  }
}

export function createNodeHost(root: string, options: NodeHostOptions = {}): NodeHost {
  const absoluteRoot = resolve(root)
  let gitignore: Promise<((path: string) => boolean) | undefined> | undefined
  let treeCache: TreeSnapshot | undefined
  let fileReadCache: Map<string, string | undefined> | undefined
  const cacheDir = options.cacheDir === false
    ? undefined
    : options.cacheDir ?? join(absoluteRoot, 'node_modules/.cache/x18n')
  const cache = cacheDir
    ? createFileCache(join(cacheDir, hashText(absoluteRoot)))
    : undefined
  const full = (path: string): string => resolve(absoluteRoot, path)
  let identity: Promise<ReviewAuthor | undefined> | undefined

  const getTree = (): TreeSnapshot => {
    treeCache ??= walkTree(absoluteRoot)
    return treeCache
  }

  const host: NodeHost = {
    root: absoluteRoot,
    logger: options.logger,
    cache,
    async readFile(path) {
      if (fileReadCache) {
        if (fileReadCache.has(path))
          return fileReadCache.get(path)
        const text = readTextSync(full(path))
        fileReadCache.set(path, text)
        return text
      }
      return readTextSync(full(path))
    },
    async writeFile(path, content) {
      treeCache = undefined
      gitignore = undefined
      fileReadCache?.delete(path)
      const file = full(path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content, 'utf8')
    },
    async deleteFile(path) {
      treeCache = undefined
      gitignore = undefined
      fileReadCache?.delete(path)
      await rm(full(path), { force: true })
    },
    executeModule: path => executeFile(full(path)),
    invalidateTree: () => {
      treeCache = undefined
      gitignore = undefined
    },
    async isIgnored(path) {
      const tree = getTree()
      gitignore ??= loadGitignore(absoluteRoot, tree.gitignores)
      const ignored = await gitignore
      return ignored?.(path) === true
    },
    async glob(patterns, globOptions = {}) {
      const ignoreList = globOptions.ignore ?? []
      if (canUseFastGlob(patterns, ignoreList, absoluteRoot)) {
        if (patterns.length === 0)
          return []
        const tree = getTree()
        const match = compilePatternMatcher(patterns)
        const excluded = ignoreList.length > 0
          ? pathMatcher(ignoreList)
          : undefined
        let ignored: ((path: string) => boolean) | undefined
        if (globOptions.gitignore) {
          gitignore ??= loadGitignore(absoluteRoot, tree.gitignores)
          ignored = await gitignore
        }
        const out: string[] = []
        const all = tree.files
        for (let i = 0; i < all.length; i++) {
          const p = all[i]!
          if (match(p) && (!excluded || !excluded(p)) && (!ignored || !ignored(p)))
            out.push(p)
        }
        return out
      }
      const found = await glob([...patterns], {
        cwd: absoluteRoot,
        ignore: [
          ...ignoreList,
        ],
        dot: false,
        followSymbolicLinks: false,
      })
      const paths = sep === '\\'
        ? found.map(toPosix)
        : found
      if (!globOptions.gitignore)
        return paths.sort()
      gitignore ??= loadGitignore(absoluteRoot)
      const ignored = await gitignore
      return (ignored
        ? paths.filter(path => !ignored(path))
        : paths).sort()
    },
    watch(_patterns, onChange): Disposable {
      let pending: FileEvent[] = []
      let timer: ReturnType<typeof setTimeout> | undefined
      let disposed = false
      let watcher: { close: () => Promise<void> } | undefined
      const push = (type: FileEvent['type']) => (file: string): void => {
        if (disposed)
          return
        treeCache = undefined
        gitignore = undefined
        const path = toPosix(relative(absoluteRoot, file))
        if (path.startsWith('..') || path.includes('node_modules/') || path.startsWith('.git/'))
          return
        pending.push({ type, path })
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (disposed)
            return
          const events = pending
          pending = []
          onChange(events)
        }, 50)
      }
      void import('chokidar').then(({ watch: chokidar }) => {
        if (disposed)
          return
        const w = chokidar(absoluteRoot, {
          ignoreInitial: true,
          ignored: (path: string) => /[/\\](?:node_modules|\.git)(?:[/\\]|$)/.test(path),
        })
        w.on('add', push('create')).on('change', push('change')).on('unlink', push('delete'))
        watcher = w
      })
      return {
        dispose: () => {
          disposed = true
          clearTimeout(timer)
          void watcher?.close()
        },
      }
    },
    identity: () => identity ??= gitIdentity(absoluteRoot),
    env: name => process.env[name],
    flush: async () => cache?.flush(),
  }

  treeCacheControl.set(host, {
    begin() {
      treeCache = undefined
      fileReadCache = new Map()
    },
    end() {
      fileReadCache = undefined
    },
    invalidate() {
      treeCache = undefined
    },
  })

  return host
}
