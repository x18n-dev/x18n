import type { CacheStore, Disposable, FileEvent, Host, Logger, ReviewAuthor } from '@x18n/core'
import type { Ignore } from 'ignore'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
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
const treeCacheControl = new WeakMap<NodeHost, { begin: () => void, end: () => void }>()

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

function parseCacheFile(text: string): Map<string, string> {
  const map = new Map<string, string>()
  let i = 0
  const len = text.length
  while (i < len) {
    const colon1 = text.indexOf(':', i)
    if (colon1 === -1)
      break
    const kLen = Number.parseInt(text.slice(i, colon1), 10)
    const kStart = colon1 + 1
    const kEnd = kStart + kLen
    if (Number.isNaN(kLen) || kLen < 0 || kEnd > len)
      break
    const key = text.slice(kStart, kEnd)
    const colon2 = text.indexOf(':', kEnd)
    if (colon2 === -1)
      break
    const vLen = Number.parseInt(text.slice(kEnd, colon2), 10)
    const vStart = colon2 + 1
    const vEnd = vStart + vLen
    if (Number.isNaN(vLen) || vLen < 0 || vEnd > len)
      break
    map.set(key, text.slice(vStart, vEnd))
    i = vEnd
  }
  return map
}

function serializeCacheFile(entries: ReadonlyMap<string, string>): string {
  const parts: string[] = []
  for (const [key, value] of entries)
    parts.push(`${key.length}:${key}${value.length}:${value}`)
  return parts.join('')
}

/**
 * A persistent cache in one length-prefixed file (no double JSON escaping). A flush merges into the file as it is on
 * disk, so a run that never reads an entry keeps it, and `prune` drops a namespace the run rebuilt from scratch.
 */
function createFileCache(dir: string): CacheStore & { flush: () => Promise<void> } {
  const file = join(dir, 'cache.v2')
  let stored: Map<string, string> | undefined
  const used = new Map<string, string>()
  const pruned = new Set<string>()
  let dirty = false
  const read = (): Map<string, string> => {
    const text = readTextSync(file)
    return text !== undefined
      ? parseCacheFile(text)
      : new Map<string, string>()
  }
  // One read for every `get`.
  const load = (): Map<string, string> => {
    stored ??= read()
    return stored
  }
  return {
    async get(key) {
      const value = used.get(key) ?? load().get(key)
      if (value !== undefined)
        used.set(key, value)
      return value
    },
    async set(key, value) {
      used.set(key, value)
      dirty = true
    },
    async prune(prefix) {
      pruned.add(prefix)
      dirty = true
    },
    async flush() {
      if (!dirty)
        return
      // Merged into a fresh read: another command can have written since this one started.
      const merged = read()
      for (const key of merged.keys()) {
        if (!used.has(key) && [...pruned].some(prefix => key.startsWith(prefix)))
          merged.delete(key)
      }
      for (const [key, value] of used)
        merged.set(key, value)
      await mkdir(dir, { recursive: true })
      await writeFile(file, serializeCacheFile(merged))
      stored = merged
      // A prune is spent by the flush that applied it, so a later flush keeps what another process wrote meanwhile.
      pruned.clear()
      dirty = false
    },
  }
}

export function createNodeHost(root: string, options: NodeHostOptions = {}): NodeHost {
  const absoluteRoot = resolve(root)
  let gitignore: Promise<((path: string) => boolean) | undefined> | undefined
  let loading = false
  let treeCache: TreeSnapshot | undefined
  const cacheDir = options.cacheDir === false
    ? undefined
    : options.cacheDir ?? join(absoluteRoot, 'node_modules/.cache/x18n')
  const cache = cacheDir
    ? createFileCache(join(cacheDir, hashText(absoluteRoot)))
    : undefined
  const full = (path: string): string => resolve(absoluteRoot, path)
  let identity: Promise<ReviewAuthor | undefined> | undefined

  const getTree = (): TreeSnapshot => {
    if (loading) {
      treeCache ??= walkTree(absoluteRoot)
      return treeCache
    }
    return walkTree(absoluteRoot)
  }

  const host: NodeHost = {
    root: absoluteRoot,
    logger: options.logger,
    cache,
    async readFile(path) {
      return readTextSync(full(path))
    },
    async writeFile(path, content) {
      treeCache = undefined
      const file = full(path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content, 'utf8')
    },
    async deleteFile(path) {
      treeCache = undefined
      await rm(full(path), { force: true })
    },
    executeModule: path => executeFile(full(path)),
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
        treeCache = undefined
        const path = toPosix(relative(absoluteRoot, file))
        if (path.startsWith('..') || path.includes('node_modules/') || path.startsWith('.git/'))
          return
        pending.push({ type, path })
        clearTimeout(timer)
        timer = setTimeout(() => {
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
      loading = true
      treeCache = undefined
    },
    end() {
      loading = false
      treeCache = undefined
    },
  })

  return host
}
