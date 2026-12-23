import type { ConfigDraft, Preset, ResolvedConfig } from '@x18n/core'
import type { SfcFluentBlocksOptions } from '../../finders/sfc-blocks'
import type { FluentVueRootBundles } from './project-config'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { sfcFluentBlocks } from '../../finders/sfc-blocks'
import { fluent } from '../../placeholders'
import { blockMatchesRootBundles, loadFluentVueRootBundles } from './project-config'

const projectStateKey = Symbol('x18n:fluent-vue-project-state')

const unknownRootBundles: FluentVueRootBundles = {
  locales: undefined,
}

function stateOf(config: ResolvedConfig): FluentVueRootBundles {
  // SAFETY: the preset attaches the state as an enumerable symbol on its config draft; core copies it onto the frozen config.
  return Object.getOwnPropertyDescriptor(config, projectStateKey)?.value as FluentVueRootBundles | undefined ?? unknownRootBundles
}

function blockLayer(projectOf: (config: ResolvedConfig) => FluentVueRootBundles): NonNullable<SfcFluentBlocksOptions['layerOf']> {
  return (_scripts, block, context) => {
    if (block.locale === undefined || !blockMatchesRootBundles(block.locale, projectOf(context.config)))
      return false
    return 'file'
  }
}

export function fluentVue(): Preset {
  return {
    name: 'fluent-vue',
    plugins: [
      {
        name: 'x18n:fluent-vue-project-config',
        async config(draft: ConfigDraft, ctx) {
          const state = await loadFluentVueRootBundles(ctx.host, {
            exclude: [
              ...draft.usage.exclude,
              ...(ctx.user.usage?.exclude ?? []),
            ],
            gitignore: ctx.user.usage?.gitignore ?? draft.usage.gitignore,
          })
          Object.defineProperty(draft, projectStateKey, {
            value: state,
            enumerable: true,
            configurable: true,
          })
        },
      },
      createLibraryPlugin({
        name: 'x18n:fluent-vue',
        calls: [
          {
            callee: [
              '$t',
              '$ta',
              'fluent.format',
              'fluent.formatAttrs',
              'this.$t',
              'this.$ta',
            ],
            // fluent-vue reads the bundle the component provides, so a call reads its own file first.
            layer: {
              default: 'file',
            },
          },
          {
            callee: 'useFluent',
            factory: true,
            returns: ['$t', '$ta', 'format', 'formatAttrs'],
            layer: {
              default: 'file',
            },
          },
        ],
        regex: [
          {
            extensions: ['vue'],
            patterns: ['v-t:({key})[\\s\\n=>]', '<i18n[\\s\\n]+path=[\'"`]({key})[\'"`]'],
          },
        ],
        resources: [
          { pattern: 'locales/{locale}.ftl' },
          { pattern: 'src/locales/{locale}.ftl' },
        ],
        templates: [
          {
            template: '{{ $t(\'{key}\'{args}) }}',
            kinds: ['vue-template-text'],
          },
          {
            template: ':{attr}="$t(\'{key}\'{args})"',
            kinds: ['vue-attribute'],
          },
          {
            template: '$t(\'{key}\'{args})',
            kinds: ['js-string', 'js-template'],
          },
        ],
        placeholders: [fluent],
      }),
      sfcFluentBlocks({
        layerOf: blockLayer(stateOf),
      }),
    ],
  }
}

export default fluentVue
