import type { RuntimeAdapter } from './types'
import { i18nextAdapter } from './i18next'
import { packageVersion } from './version'

export const svelteI18nextAdapter: RuntimeAdapter = {
  ...i18nextAdapter,
  id: 'svelte-i18next',
  packageName: 'svelte-i18next',
  preset: 'svelte-i18next',
  version: packageVersion('svelte-i18next'),
}
