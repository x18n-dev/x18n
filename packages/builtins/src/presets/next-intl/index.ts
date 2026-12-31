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
            returns: [
              't',
              't.rich',
              't.markup',
              't.raw',
              't.has',
            ],
            keyPrefix: { arg: 0 },
          },
          {
            callee: 'getTranslations',
            factory: true,
            returns: [
              't',
              't.rich',
              't.markup',
              't.raw',
              't.has',
            ],
            keyPrefix: { arg: 0, property: 'namespace' },
          },
          {
            // `t.rich` and `t.markup` return markup, `t.raw` the raw value and `t.has` a boolean, so the text cannot
            // replace them. This spec only carries that answer; its prefix source reads like the first one, so
            // `pickFactory` never picks it over a spec that holds the namespace rules.
            callee: ['useTranslations', 'getTranslations'],
            factory: true,
            returns: ['t.rich', 't.markup', 't.raw', 't.has'],
            keyPrefix: { arg: 0 },
            text: false,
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
