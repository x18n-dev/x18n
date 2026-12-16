import type { RuntimeAdapter } from './types'
import { fluentAdapter } from './fluent'
import { gravityUiAdapter } from './gravity-ui'
import { i18nextAdapter } from './i18next'
import { linguiAdapter } from './lingui'
import { nextIntlAdapter } from './next-intl'
import { nuxtI18nMicroAdapter } from './nuxt-i18n-micro'
import { polyglotAdapter } from './polyglot'
import { reactIntlAdapter } from './react-intl'
import { aliasPreset } from './shared'
import { svelteI18nAdapter } from './svelte-i18n'
import { vscodeL10nAdapter } from './vscode-l10n'
import { vueI18nAdapter } from './vue-i18n'

export const adapters: readonly RuntimeAdapter[] = [
  vueI18nAdapter,
  aliasPreset(vueI18nAdapter, 'nuxt-i18n'),
  nuxtI18nMicroAdapter,
  i18nextAdapter,
  aliasPreset(i18nextAdapter, 'react-i18next'),
  aliasPreset(i18nextAdapter, 'svelte-i18next'),
  aliasPreset(i18nextAdapter, 'angular-i18next'),
  nextIntlAdapter,
  reactIntlAdapter,
  aliasPreset(reactIntlAdapter, 'ember-intl'),
  aliasPreset(reactIntlAdapter, 'adonisjs'),
  svelteI18nAdapter,
  linguiAdapter,
  fluentAdapter,
  aliasPreset(fluentAdapter, 'fluent-react'),
  polyglotAdapter,
  gravityUiAdapter,
  vscodeL10nAdapter,
]
