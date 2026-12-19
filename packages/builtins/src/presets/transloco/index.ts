import type { Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { doubleBraces } from '../../placeholders'
import { angularTemplates, htmlTemplates } from '../shared/angular-templates'
import { translocoScopes } from './scopes'

export function transloco(): Preset {
  return {
    name: 'transloco',
    plugins: [
      createLibraryPlugin({
        name: 'x18n:transloco',
        // The scope folder `todos-page` is the key prefix `todosPage.`.
        namespace: { fromPath: 'camel' },
        calls: [
          {
            callee: [
              'translate',
              'translocoService.translate',
              'transloco.translate',
            ],
          },
          {
            // `selectTranslate` returns an observable of the message, not the message.
            callee: [
              'translocoService.selectTranslate',
              'transloco.selectTranslate',
            ],
            text: false,
          },
        ],
        regex: [
          {
            extensions: angularTemplates,
            patterns: [
              '[`\'"]({key})[`\'"][\\s\\n]*\\|[\\s\\n]*transloco\\b',
              '[^\\w\\d]t\\([\\s\\n]*[\'"`]({key})[\'"`]',
              // Not `bind-transloco`, whose `-` before `transloco` is excluded.
              '[^*\\w\\d-]transloco[\\s\\n]*=[\\s\\n]*[\'"`]({key})[\'"`]',
              // A literal string expression on `[transloco]` or its `bind-` spelling. Dynamic expressions are not read.
              '(?<![*\\w\\d-])(?:\\[transloco\\]|bind-transloco)[\\s\\n]*=[\\s\\n]*["\'][\\s\\n]*[\'"`]({key})[\'"`][\\s\\n]*["\']',
            ],
          },
        ],
        resources: [
          { pattern: 'src/assets/i18n/{locale}.json' },
          { pattern: 'src/assets/i18n/{namespaces}/{locale}.json' },
        ],
        templates: [
          {
            template: '{{ \'{key}\' | transloco }}',
            kinds: ['html-text'],
          },
          {
            template: '[{attr}]="\'{key}\' | transloco"',
            kinds: ['html-attribute'],
          },
          {
            template: 'translate(\'{key}\'{args})',
            kinds: ['js-string', 'js-template'],
            imports: ['import { translate } from \'@jsverse/transloco\''],
          },
        ],
        placeholders: [doubleBraces],
      }),
      htmlTemplates(),
      translocoScopes(),
    ],
  }
}

export default transloco
