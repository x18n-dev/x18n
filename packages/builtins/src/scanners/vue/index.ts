import type { Plugin, Scanner } from '@x18n/core'
import { loadParser } from '../shared/js'
import { scanVueText } from '../shared/vue'
import { loadVueParser } from '../shared/vue-compiler'

/** Vue SFCs: `<script>` through the `js` scanner, template expressions, `v-t`, `<i18n-t keypath>`. */
export function vue(): Plugin {
  const scanner: Scanner = {
    id: 'x18n:vue',
    extensions: ['vue'],
    async scan(file, ctx) {
      const [baseParse, parseJs] = await Promise.all([
        loadVueParser(),
        loadParser(),
      ])
      return scanVueText(parseJs, baseParse, file.text, {
        calls: ctx.calls,
        ignoreCallees: ctx.config.extract.ignoreCallees,
        textAttributes: ctx.config.extract.attributes,
      })
    },
  }
  return {
    name: 'x18n:scanner-vue',
    scanners: [scanner],
  }
}

export default vue
