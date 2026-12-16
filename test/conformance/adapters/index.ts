import type { RuntimeAdapter } from './types'
import { i18nextAdapter } from './i18next'
import { nextIntlAdapter } from './next-intl'
import { reactIntlAdapter } from './react-intl'
import { svelteI18nAdapter } from './svelte-i18n'
import { vueI18nAdapter } from './vue-i18n'

export const adapters: readonly RuntimeAdapter[] = [
  vueI18nAdapter,
  i18nextAdapter,
  nextIntlAdapter,
  reactIntlAdapter,
  svelteI18nAdapter,
]
