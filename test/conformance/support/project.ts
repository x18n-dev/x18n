import type { Project, UserConfig } from '@x18n/core'
import type { Fixture, FixtureSource, ResolvedFixture, RuntimeAdapter } from '../adapters/types'
import { createBuiltins } from '@x18n/builtins'
import { createMemoryHost, createProject, resolveConfig } from '@x18n/core'

async function resolveSource<T extends object>(source: FixtureSource<T>): Promise<T> {
  return typeof source === 'function'
    ? await source()
    : source
}

/** Settles async fixture resource loaders before x18n or a runtime consumes the fixture. */
export async function resolveFixture(fixture: Fixture): Promise<ResolvedFixture> {
  const [messages, namespaces, keysets, routes] = await Promise.all([
    resolveSource(fixture.messages),
    fixture.namespaces === undefined
      ? undefined
      : resolveSource(fixture.namespaces),
    fixture.keysets === undefined
      ? undefined
      : resolveSource(fixture.keysets),
    fixture.routes === undefined
      ? undefined
      : resolveSource(fixture.routes),
  ])
  return {
    ...fixture,
    messages,
    namespaces,
    keysets,
    routes,
  }
}

export async function fixtureProject(adapter: RuntimeAdapter, fixture: Fixture): Promise<Project> {
  const resolved = await resolveFixture(fixture)
  const files: Record<string, string> = {}
  for (const locale of resolved.locales)
    files[`locales/${locale}.json`] = `${JSON.stringify(resolved.messages[locale] ?? {}, null, 2)}\n`
  Object.assign(files, resolved.files)
  const fallback = resolved.fallbackLocale
  const config: UserConfig = {
    sourceLocale: resolved.sourceLocale,
    locales: [...resolved.locales],
    resources: [
      { pattern: 'locales/{locale}.json' },
    ],
    presets: [adapter.preset],
    ...(fallback
      ? {
          localeFallbacks: Object.fromEntries(resolved.locales
            .filter(locale => locale !== resolved.sourceLocale)
            .map(locale => [locale, fallback])),
        }
      : {}),
    ...resolved.config,
  }
  const host = createMemoryHost(files)
  const setup = await resolveConfig({
    host,
    config,
    builtins: await createBuiltins(),
  })
  const project = createProject({ host, setup })
  await project.ready
  return project
}
