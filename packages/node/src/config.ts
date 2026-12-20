import type { JsonObject, Plugin, Preset, UserConfig } from '@x18n/core'
import type { Jiti } from 'jiti'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { errors, isX18nError, PluginFileSchema, validate } from '@x18n/core'

export const configFileNames: readonly string[] = [
  'x18n.config.ts',
  'x18n.config.mts',
  'x18n.config.js',
  'x18n.config.mjs',
  'x18n.config.yml',
  'x18n.config.yaml',
  'x18n.config.json',
]

/** The config file in `dir`, if any. */
export function findConfigFile(dir: string): string | undefined {
  for (const name of configFileNames) {
    const file = join(dir, name)
    if (existsSync(file))
      return file
  }
  return undefined
}

/** The nearest config file at or above `cwd`, stopping at the git root. */
export function findConfigUpward(cwd: string): string | undefined {
  let dir = resolve(cwd)
  while (true) {
    const found = findConfigFile(dir)
    if (found)
      return found
    const parent = dirname(dir)
    if (parent === dir || existsSync(join(dir, '.git')))
      return undefined
    dir = parent
  }
}

/** One config file per directory below `dir`, shallowest first. */
export async function findConfigsBelow(dir: string): Promise<string[]> {
  const { glob } = await import('tinyglobby')
  const files = await glob(configFileNames.map(name => `**/${name}`), {
    cwd: dir,
    absolute: true,
    ignore: ['**/node_modules/**'],
  })
  const dirs = [
    ...new Set(files.map(file => dirname(file))),
  ]
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  return dirs.flatMap(found => findConfigFile(found) ?? [])
}

// Bundled to CJS (the VS Code extension), `import.meta` is empty: there the aliases are skipped
// and configs resolve x18n's packages from the project, like any other dependency.
function resolveOwn(specifier: string): string | undefined {
  try {
    return fileURLToPath(import.meta.resolve(specifier))
  }
  catch {
    // Unresolvable specifiers stay unaliased and resolve from the project.
  }
}

let jitiPromise: Promise<Jiti> | undefined

/** Lazily loads `jiti` and resolves x18n aliases only when a JS/TS config, plugin or executed resource is imported. */
function getJiti(): Promise<Jiti> {
  jitiPromise ??= Promise.all([
    import('jiti'),
    import('@x18n/builtins/presets'),
  ]).then(([{ createJiti }, { presets }]) => {
    // Configs and plugins import x18n's own packages; resolve them to the copies x18n runs from,
    // so a project needs no install of its own (`npx @x18n/cli`, a config written by `x18n init`).
    // jiti matches aliases by prefix, so each preset subpath gets its own exact alias.
    const ownSpecifiers = [
      '@x18n/core',
      ...Object.keys(presets).map(name => `@x18n/builtins/presets/${name}`),
    ]
    const alias: Record<string, string> = {}
    for (const specifier of ownSpecifiers) {
      const file = resolveOwn(specifier)
      if (file)
        alias[specifier] = file
    }
    return createJiti(import.meta.url ?? pathToFileURL(__filename).href, {
      moduleCache: false,
      interopDefault: true,
      alias,
    })
  })
  return jitiPromise
}

async function parseYaml(text: string): Promise<unknown> {
  const { parse } = await import('yaml')
  return parse(text)
}

const nativeFallbackCodes = new Set([
  'ERR_MODULE_NOT_FOUND',
  'ERR_UNKNOWN_FILE_EXTENSION',
  'ERR_UNSUPPORTED_DIR_IMPORT',
  'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
  'ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING',
  'ERR_INVALID_TYPESCRIPT_SYNTAX',
  'ERR_IMPORT_ATTRIBUTE_MISSING',
])

const loadedNativeUrls = new Set<string>()

function canNativeImport(file: string): boolean {
  if (/\.[cm]?js$/i.test(file))
    return true
  if (/\.[cm]?ts$/i.test(file))
    return Boolean(process.features.typescript)
  return false
}

const missingCjsGlobal = /^(?:__dirname|__filename|require) is not defined\b/

function isMissingCjsGlobal(error: unknown): boolean {
  return error instanceof ReferenceError && missingCjsGlobal.test(error.message)
}

/** A parse failure from Node's module loader has only internal frames; runtime throws carry a module frame. */
function isLoadTimeSyntaxError(error: SyntaxError): boolean {
  const frames = error.stack?.split('\n').filter(line => line.trimStart().startsWith('at ')) ?? []
  return frames.length > 0 && frames.every(line => line.includes('node:internal/'))
}

function shouldFallbackToJiti(error: unknown): boolean {
  if (!(error instanceof Error))
    return false
  if (error instanceof SyntaxError)
    return isLoadTimeSyntaxError(error)
  if (isMissingCjsGlobal(error))
    return true
  const code = 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
  return code !== undefined && nativeFallbackCodes.has(code)
}

function unwrapDefault(mod: unknown): unknown {
  if (!isObject(mod) || !('default' in mod))
    return mod
  const def = mod.default
  if (isObject(def) && '__esModule' in def && 'default' in def)
    return def.default
  return def
}

async function importWithJiti(file: string): Promise<unknown> {
  const jiti = await getJiti()
  return jiti.import(pathToFileURL(file).href, { default: true })
}

interface ImportedModule {
  readonly value: unknown
  readonly native: boolean
}

async function importModuleResult(file: string): Promise<ImportedModule> {
  const href = pathToFileURL(file).href
  if (canNativeImport(file) && existsSync(file) && !loadedNativeUrls.has(href)) {
    loadedNativeUrls.add(href)
    try {
      return {
        value: unwrapDefault(await import(href)),
        native: true,
      }
    }
    catch (error) {
      if (!shouldFallbackToJiti(error))
        throw error
    }
  }
  // Re-loads go through jiti so changed CJS configs and relative helpers are fresh, like its `moduleCache: false`.
  return {
    value: await importWithJiti(file),
    native: false,
  }
}

/** Imports a JS or TS module (config, plugin). Tries native Node ESM/TS first to avoid loading `jiti` on the common path. */
export async function importModule(file: string): Promise<unknown> {
  return (await importModuleResult(file)).value
}

/**
 * Runs a JS or TS file afresh and returns its default export, or its exports without one (an executed resource).
 * Evaluated from its text, since Node caches a native `.mjs` import for the life of the process.
 */
export async function executeFile(file: string): Promise<unknown> {
  const [jiti, source] = await Promise.all([
    getJiti(),
    readFile(file, 'utf8'),
  ])
  const exports: unknown = await jiti.evalModule(source, {
    filename: file,
    async: true,
    forceTranspile: true,
  })
  return isObject(exports) && 'default' in exports
    ? exports.default
    : exports
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

async function readConfigExport(loaded: unknown, file: string): Promise<UserConfig> {
  const config = typeof loaded === 'function'
    ? await (loaded as () => unknown)()
    : loaded
  if (!isObject(config))
    throw errors.X18N0002({ file, reason: 'it does not export a config object' })
  return config as UserConfig // TS configs are typed by `defineConfig`; `resolveConfig` validates the serializable part
}

export async function loadConfigFile(file: string): Promise<UserConfig> {
  try {
    if (/\.ya?ml$/.test(file)) {
      const data: unknown = await parseYaml(readFileSync(file, 'utf8'))
      return (data ?? {}) as UserConfig // validated by `resolveConfig` against `ConfigSchema`
    }
    if (file.endsWith('.json'))
      return JSON.parse(readFileSync(file, 'utf8')) as UserConfig // validated by `resolveConfig`
    const imported = await importModuleResult(file)
    try {
      return await readConfigExport(imported.value, file)
    }
    catch (error) {
      if (!imported.native || !isMissingCjsGlobal(error))
        throw error
      return await readConfigExport(await importWithJiti(file), file)
    }
  }
  catch (error) {
    if (isX18nError(error))
      throw error
    throw errors.X18N0002({
      file,
      reason: error instanceof Error
        ? error.message
        : String(error),
      cause: error,
    })
  }
}

/** Loads a YAML plugin file (`*.x18n-plugin.yml`). */
export async function loadYamlPlugin(file: string): Promise<Plugin | Preset> {
  const data: unknown = await parseYaml(readFileSync(file, 'utf8'))
  const result = validate(PluginFileSchema, data)
  if (!result.success) {
    throw errors.X18N1004({
      file,
      issues: result.issues.map(i => `${i.path || '(root)'}: ${i.message}`).join('; '),
    })
  }
  const { compileYamlPlugin } = await import('./yaml-plugin')
  return compileYamlPlugin(result.output)
}

function isPluginLike(value: unknown): value is Plugin | Preset {
  return isObject(value) && 'name' in value && typeof value.name === 'string'
}

/** Resolves a plugin specifier relative to the config directory: a YAML file, a module path, or a package name. */
export function createPluginLoader(dir: string): (specifier: string, options: JsonObject | undefined) => Promise<Plugin | Preset> {
  return async (specifier, options) => {
    try {
      const local = specifier.startsWith('.') || isAbsolute(specifier)
      const file = local
        ? resolve(dir, specifier)
        : createRequire(join(dir, 'package.json')).resolve(specifier)
      if (/\.ya?ml$/.test(file))
        return await loadYamlPlugin(file)
      const imported = await importModuleResult(file)
      let plugin: unknown
      try {
        plugin = typeof imported.value === 'function'
          ? (imported.value as (options: JsonObject | undefined) => unknown)(options)
          : imported.value
      }
      catch (error) {
        if (!imported.native || !isMissingCjsGlobal(error))
          throw error
        const fallback = await importWithJiti(file)
        plugin = typeof fallback === 'function'
          ? (fallback as (options: JsonObject | undefined) => unknown)(options)
          : fallback
      }
      if (!isPluginLike(plugin))
        throw new Error('the module does not export a plugin or a plugin factory')
      return plugin
    }
    catch (error) {
      if (isX18nError(error))
        throw error
      throw errors.X18N1001({
        specifier,
        reason: error instanceof Error
          ? error.message
          : String(error),
        cause: error,
      })
    }
  }
}

/** Workspace package directories of `root`, from `pnpm-workspace.yaml` or the `workspaces` field of `package.json`. */
async function workspacePackages(root: string): Promise<string[]> {
  const pnpmFile = join(root, 'pnpm-workspace.yaml')
  const pkgFile = join(root, 'package.json')
  const pnpm: unknown = existsSync(pnpmFile)
    ? await parseYaml(readFileSync(pnpmFile, 'utf8') || '{}')
    : {}
  const manifest: unknown = existsSync(pkgFile)
    ? JSON.parse(readFileSync(pkgFile, 'utf8') || '{}')
    : {}
  const field = (value: unknown, key: string): unknown => typeof value === 'object' && value !== null && key in value
    ? new Map(Object.entries(value)).get(key)
    : undefined
  const workspaces = field(manifest, 'workspaces')
  const patterns = [
    field(pnpm, 'packages'),
    workspaces,
    field(workspaces, 'packages'),
  ]
    .flatMap(list => Array.isArray(list)
      ? list.filter((item): item is string => typeof item === 'string')
      : [])
  if (patterns.length === 0)
    return []
  const { glob } = await import('tinyglobby')
  const manifests = await glob(patterns.filter(p => !p.startsWith('!')).map(p => `${p.replace(/\/$/, '')}/package.json`), {
    cwd: root,
    ignore: [
      '**/node_modules/**',
      ...patterns.filter(p => p.startsWith('!')).map(p => p.slice(1)),
    ],
  })
  return manifests.map(file => dirname(file)).sort()
}

/**
 * Directories, relative to `root`, whose manifests count for preset detection: the parents up to the
 * git root (`..`, `../..`), and the workspace packages of a monorepo root, where the i18n library is often listed.
 */
export async function manifestRootsOf(root: string, gitRoot: string | undefined): Promise<string[]> {
  const out: string[] = []
  const top = gitRoot ?? resolve(root)
  let dir = resolve(root)
  while (dir !== top && dir.startsWith(top)) {
    dir = dirname(dir)
    out.push(relative(root, dir).replace(/\\/g, '/'))
  }
  return [
    ...out,
    ...await workspacePackages(root),
  ]
}
