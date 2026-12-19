import type { Preset } from '@x18n/core'
import { vueI18nPlugins } from './shared'

export interface VueI18nOptions {
  /** vue-i18n compiler option: every `<i18n>` block is global instead of component-local. Default false. */
  readonly globalSFCScope?: boolean | undefined
}

export function vueI18n(options: VueI18nOptions = {}): Preset {
  return {
    name: 'vue-i18n',
    plugins: vueI18nPlugins(options),
  }
}

export default vueI18n
