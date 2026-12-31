import type { Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { icu, icuSyntax } from '../../placeholders'
import { nextIntlTypegen } from '../shared/typegen'

export function nextIntl(): Preset {
  return {
    name: 'next-intl',
    plugins: [
      createLibraryPlugin({
        name: 'x18n:next-intl',
        typegen: nextIntlTypegen,
        calls: [
          {
            callee: ['useTranslations', 'getTranslations'],
            factory: true,
            returns: ['t'],
            keyPrefix: { arg: 0 },
            params: { arg: 1 },
          },
          {
            callee: ['useTranslations', 'getTranslations'],
            factory: true,
            returns: ['t.rich', 't.markup'],
            keyPrefix: { arg: 0 },
            params: { arg: 1 },
            text: false,
          },
          {
            // `t.raw` returns the raw value and `t.has` a boolean, and neither takes values.
            callee: ['useTranslations', 'getTranslations'],
            factory: true,
            returns: ['t.raw', 't.has'],
            keyPrefix: { arg: 0 },
            params: undefined,
            text: false,
          },
          {
            callee: 'getTranslations',
            factory: true,
            returns: ['t'],
            keyPrefix: { arg: 0, property: 'namespace' },
            params: { arg: 1 },
          },
        ],
        resources: [
          { pattern: 'messages/{locale}.json' },
          { pattern: 'src/messages/{locale}.json' },
        ],
        templates: [
          {
            template: '{t(\'{key}\'{args})}',
            kinds: ['jsx-text'],
          },
          {
            template: '{attr}={t(\'{key}\'{args})}',
            kinds: ['jsx-attribute'],
          },
          {
            template: 't(\'{key}\'{args})',
            kinds: ['js-string', 'js-template'],
          },
        ],
        placeholders: [icu],
        messageSyntax: icuSyntax,
      }),
    ],
  }
}

export default nextIntl
