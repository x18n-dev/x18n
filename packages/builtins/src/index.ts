import type { Builtins, Plugin, Reporter } from '@x18n/core'
// The maps are imported through the package entries, not bundled, so each entry keeps its own module.
import { formats } from '@x18n/builtins/formats'
import { presets } from '@x18n/builtins/presets'
import { reporters } from '@x18n/builtins/reporters'
import { scanners } from '@x18n/builtins/scanners'
import regex from '@x18n/builtins/scanners/regex'
import { recommended } from './checks'
import { pattern } from './finders/pattern'
import { manifests } from './manifests'
import { reviews } from './reviews'
import { bareId } from './shared/ids'

/** Plugins that are always on, and the presets that `'auto'` detects. Formats, scanners, presets and reporters load on demand; `regex` is always loaded. */
export async function createBuiltins(): Promise<Builtins> {
  const formatPlugins: Plugin[] = Object.entries(formats).map(([id, entry]) => ({
    name: `x18n:format-${bareId(id)}`,
    lazyFormats: [
      { id, ...entry },
    ],
  }))
  const scannerPlugins: Plugin[] = Object.entries(scanners).map(([id, entry]) => ({
    name: `x18n:scanner-${bareId(id)}`,
    lazyScanners: [
      { id, ...entry },
    ],
  }))
  const reporterList: Reporter[] = Object.entries(reporters).map(([id, load]) => ({
    id,
    async report(inputs, ctx) {
      return (await load()).default.report(inputs, ctx)
    },
  }))
  const reporterPlugin: Plugin = { name: 'x18n:reporters', reporters: reporterList }
  return {
    plugins: [
      manifests(),
      ...formatPlugins,
      pattern(),
      ...scannerPlugins,
      regex(),
      recommended(),
      reviews(),
      reporterPlugin,
    ],
    presets,
  }
}
