import type { RuntimeAdapter } from './types'
import { adonisjsAdapter } from './adonisjs'
import { angularI18nextAdapter } from './angular-i18next'
import { angularLocalizeAdapter } from './angular-localize'
import { fluentReactAdapter } from './fluent-react'
import { fluentVueAdapter } from './fluent-vue'
import { gravityUiAdapter } from './gravity-ui'
import { i18nextAdapter } from './i18next'
import { formatjsIntlAdapter } from './intl-base'
import { laravelVueI18nAdapter } from './laravel-vue-i18n'
import { linguiAdapter } from './lingui'
import { nextInternationalAdapter } from './next-international'
import { nextIntlAdapter } from './next-intl'
import { nuxtI18nMicroAdapter } from './nuxt-i18n-micro'
import { polyglotAdapter } from './polyglot'
import { reactI18nextAdapter } from './react-i18next'
import { reactIntlAdapter } from './react-intl'
import { aliasPreset } from './shared'
import { svelteI18nAdapter } from './svelte-i18n'
import { svelteI18nextAdapter } from './svelte-i18next'
import { typesafeI18nAdapter } from './typesafe-i18n'
import { vscodeL10nAdapter } from './vscode-l10n'
import { vueI18nAdapter } from './vue-i18n'

export const adapters: readonly RuntimeAdapter[] = [
  vueI18nAdapter,
  aliasPreset(vueI18nAdapter, 'nuxt-i18n'),
  nuxtI18nMicroAdapter,
  i18nextAdapter,
  reactI18nextAdapter,
  svelteI18nextAdapter,
  angularI18nextAdapter,
  nextInternationalAdapter,
  nextIntlAdapter,
  reactIntlAdapter,
  aliasPreset(formatjsIntlAdapter, 'ember-intl'),
  adonisjsAdapter,
  svelteI18nAdapter,
  linguiAdapter,
  fluentVueAdapter,
  fluentReactAdapter,
  polyglotAdapter,
  gravityUiAdapter,
  typesafeI18nAdapter,
  laravelVueI18nAdapter,
  angularLocalizeAdapter,
  vscodeL10nAdapter,
]
