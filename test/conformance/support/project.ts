import type { Project } from '@x18n/core'
import type { RuntimeAdapter } from '../adapters/types'
import { createBuiltins } from '@x18n/builtins'
import { createMemoryHost, createProject, resolveConfig } from '@x18n/core'

export async function fixtureProject(adapter: RuntimeAdapter, fixture: {
  readonly sourceLocale: string
  readonly locales: readonly string[]
  readonly fallbackLocale?: string | false | undefined
  readonly messages: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}): Promise<Project> {
  const files: Record<string, string> = {}
  for (const locale of fixture.locales)
    files[`locales/${locale}.json`] = `${JSON.stringify(fixture.messages[locale] ?? {}, null, 2)}\n`
  const fallback = fixture.fallbackLocale
  const config = {
    sourceLocale: fixture.sourceLocale,
    locales: [...fixture.locales],
    resources: [
      { pattern: 'locales/{locale}.json' },
    ],
    presets: [adapter.preset],
    ...(fallback
      ? {
          localeFallbacks: Object.fromEntries(fixture.locales
            .filter(locale => locale !== fixture.sourceLocale)
            .map(locale => [locale, fallback])),
        }
      : {}),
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
