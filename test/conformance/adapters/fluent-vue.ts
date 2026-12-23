import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import { createFluentVue } from 'fluent-vue'
import { flattenMessages, isRecord } from './shared'
import { packageVersion } from './version'

function collectVars(node: unknown, found: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node)
      collectVars(item, found)
    return
  }
  if (!isRecord(node))
    return
  if (node.type === 'var' && typeof node.name === 'string')
    found.add(node.name)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'location' || key === 'span')
      continue
    if (typeof value === 'object' && value !== null)
      collectVars(value, found)
  }
}

function fluentPlaceholders(message: string): { readonly placeholders: string[], readonly valid: boolean } {
  const resource = new FluentResource(`message = ${message}`)
  const bundle = new FluentBundle('en')
  const valid = bundle.addResource(resource).length === 0
  const found = new Set<string>()
  collectVars(resource.body, found)
  return {
    placeholders: [...found].sort(),
    valid,
  }
}

interface FluentVueRuntime {
  readonly bundle: FluentBundle
  readonly ids: ReadonlyMap<string, string>
  readonly fluent: ReturnType<typeof createFluentVue>
}

function createRuntime(locale: string, messages: Readonly<Record<string, unknown>>): FluentVueRuntime {
  const runtime = createBundle(locale, messages)
  const fluent = createFluentVue({
    bundles: [runtime.bundle],
    warnMissing: false,
  })
  return { ...runtime, fluent }
}

function createBundle(locale: string, messages: Readonly<Record<string, unknown>>): { readonly bundle: FluentBundle, readonly ids: ReadonlyMap<string, string> } {
  const entries = Object.entries(flattenMessages(messages))
  const ids = new Map(entries.map(([key], index) => [key, `m${index}`]))
  const resource = entries
    .map(([key, value]) => `${ids.get(key)!} = ${value}`)
    .join('\n')
  const bundle = new FluentBundle(locale)
  const errors = bundle.addResource(new FluentResource(resource))
  if (errors.length)
    throw new Error(`Fluent syntax errors for ${locale}: ${errors.map(String).join(', ')}`)
  return { bundle, ids }
}

export const fluentVueAdapter: RuntimeAdapter = {
  id: 'fluent-vue',
  family: 'fluent',
  packageName: 'fluent-vue',
  preset: 'fluent-vue',
  version: packageVersion('fluent-vue'),
  placeholderSyntaxIds: ['x18n:fluent'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    try {
      return fluentPlaceholders(message)
    }
    catch {
      return {
        placeholders: [],
        valid: false,
      }
    }
  },
  create(fixture: ResolvedFixture): RuntimeInstance {
    const runtimes = new Map<string, FluentVueRuntime>()
    for (const locale of fixture.locales) {
      try {
        runtimes.set(locale, createRuntime(locale, fixture.messages[locale] ?? {}))
      }
      catch {
        // A fixture message with syntax the bundle rejects counts as missing for this locale.
      }
    }
    return {
      has(key, locale) {
        const runtime = runtimes.get(locale)
        const id = runtime?.ids.get(key)
        return id !== undefined && (runtime?.bundle.hasMessage(id) ?? false)
      },
      render(query: RenderQuery): RenderResult {
        const runtime = runtimes.get(query.locale)
        const id = runtime?.ids.get(query.key)
        const message = runtime && id !== undefined
          ? runtime.bundle.getMessage(id)
          : undefined
        if (!runtime || id === undefined || !message || message.value === null) {
          return {
            text: query.key,
            missing: true,
          }
        }
        try {
          const args: Record<string, string | number> = {}
          for (const [key, value] of Object.entries(query.params ?? {})) {
            args[key] = value instanceof Date
              ? value.toISOString()
              : value
          }
          const text = runtime.fluent.format(id, args)
          return {
            text,
            missing: false,
          }
        }
        catch (error) {
          return {
            text: '',
            missing: true,
            ...(error instanceof Error
              ? { error: error.message }
              : {}),
          }
        }
      },
    }
  },
}
