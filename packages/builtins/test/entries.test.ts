import type { Plugin, Preset } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { createBuiltins } from '../src'
import { formats } from '../src/formats'
import { presets } from '../src/presets'
import { reporters } from '../src/reporters'
import { scanners } from '../src/scanners'
import html from '../src/scanners/html/entry'

describe('entries match their modules', () => {
  it.each(Object.entries(formats))('format %s', async (id, entry) => {
    const format = (await entry.load()).default().formats?.find(item => item.id === id)
    expect(format?.extensions).toEqual(entry.extensions)
  })

  it.each([
    ...Object.entries(scanners),
    // Listed by the Angular presets, not by the map.
    ['x18n:html', html] as const,
  ])('scanner %s', async (id, entry) => {
    const scanner = (await entry.load()).default().scanners?.find(item => item.id === id)
    expect(scanner?.extensions).toEqual(entry.extensions)
  })

  it.each(Object.entries(presets))('preset %s', async (name, entry) => {
    const preset = (await entry.load()).default()
    expect(preset.name).toBe(name)
    expect(preset.detect).toBeUndefined()
    expect(preset.exclusive).toBeUndefined()
  })

  it.each(Object.entries(reporters))('reporter %s', async (id, load) => {
    const reporter = (await load()).default
    expect(reporter.id).toBe(id)
  })

  it('prefixes every built-in capability id', async () => {
    const builtins = await createBuiltins()
    const presetPlugins = await Promise.all(Object.values(presets).map(async entry => (await entry.load()).default()))
    const coreIds = builtins.plugins.flatMap(capabilityIds)
    const presetIds = presetPlugins.flatMap(capabilityIds)
    const ids = coreIds.concat(presetIds)
    expect(ids.filter(id => !id.startsWith('x18n:'))).toEqual([])
  })
})

function capabilityIds(item: Plugin | Preset): string[] {
  if ('plugins' in item)
    return item.plugins.flatMap(capabilityIds)
  const groups: readonly (readonly { readonly id: string }[] | undefined)[] = [
    item.manifests,
    item.localeFinders,
    item.formats,
    item.lazyFormats,
    item.scanners,
    item.lazyScanners,
    item.extractors,
    item.checks,
    item.reporters,
    item.placeholders,
    item.messageSyntax?.literals,
    item.histories,
    item.reviewStores,
    item.translators,
  ]
  return groups.flatMap(group => (group ?? []).map(entry => entry.id))
}
