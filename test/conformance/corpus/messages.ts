import type { RuntimeFamily } from '../adapters/types'

type MessageCapability = 'placeholders' | 'static' | 'syntax'

export interface MessageCase {
  readonly id: string
  readonly capability: MessageCapability
  /** Restrict the case to one library family. Omitted cases run against every adapter that supports the capability. */
  readonly family?: RuntimeFamily | undefined
  readonly message: string
  /** Normative expected observation from the runtime spec or the x18n contract. */
  readonly expected: boolean | string | readonly string[]
  readonly locale?: string | undefined
}

export const messageCases: readonly MessageCase[] = [
  // Static text: the message has no runtime input, and x18n should decode it to the same text.
  {
    id: 'static-plain',
    expected: 'Hello world',
    capability: 'static',
    message: 'Hello world',
  },
  {
    id: 'static-key-equals-value',
    expected: 'message',
    capability: 'static',
    message: 'message',
  },
  {
    id: 'static-vue-literal-at',
    expected: 'hello@example.com',
    capability: 'static',
    family: 'vue-i18n',
    message: 'hello{\'@\'}example.com',
  },
  {
    id: 'static-vue-escape-at',
    expected: 'hello@example.com',
    capability: 'static',
    family: 'vue-i18n',
    message: 'hello\\@example.com',
  },
  {
    id: 'static-vue-literal-pipe',
    expected: 'a|b',
    capability: 'static',
    family: 'vue-i18n',
    message: 'a{\'|\'}b',
  },
  {
    id: 'static-vue-literal-quote',
    expected: 'say "hi"',
    capability: 'static',
    family: 'vue-i18n',
    message: 'say {\'"\'}hi{\'"\'}',
  },
  {
    id: 'static-vue-literal-unicode',
    expected: 'aAb',
    capability: 'static',
    family: 'vue-i18n',
    message: 'a{\'\\u0041\'}b',
  },
  {
    id: 'static-vue-spaced-literal',
    expected: 'a@b',
    capability: 'static',
    family: 'vue-i18n',
    message: 'a{ \'@\' }b',
  },
  {
    id: 'static-icu-quoted-placeholder',
    expected: 'Use {name} here',
    capability: 'static',
    family: 'icu',
    message: 'Use \'{name}\' here',
  },
  {
    id: 'static-icu-doubled-apostrophe',
    expected: 'it\'s fine',
    capability: 'static',
    family: 'icu',
    message: 'it\'\'s fine',
  },
  {
    id: 'static-icu-quoted-tag',
    expected: 'Use <b> tag',
    capability: 'static',
    family: 'icu',
    message: 'Use \'<b>\' tag',
  },

  // Placeholder extraction.
  {
    id: 'placeholders-vue-named',
    expected: ['count', 'name'],
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'Hello {name}, you have {count}',
  },
  {
    id: 'placeholders-vue-list',
    expected: ['0'],
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'Hi {0} < 5',
  },
  {
    id: 'placeholders-vue-literal-and-name',
    expected: ['name'],
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'a{\'@\'}b {name}',
  },
  {
    id: 'placeholders-vue-escaped',
    expected: [],
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'hello\\@example.com',
  },
  {
    id: 'placeholders-vue-plural',
    expected: ['count'],
    capability: 'placeholders',
    family: 'vue-i18n',
    message: '{count} item | {count} items',
  },
  {
    id: 'placeholders-vue-linked',
    expected: ['name'],
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'Hi {name} @:other',
  },
  {
    id: 'placeholders-i18next-name',
    expected: ['name'],
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hello {{name}}',
  },
  {
    id: 'placeholders-i18next-unescaped',
    expected: ['raw'],
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hello {{- raw}}',
  },
  {
    id: 'placeholders-i18next-path',
    expected: ['user.name'],
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hello {{user.name}}',
  },
  {
    id: 'placeholders-i18next-format',
    expected: ['name'],
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hi {{name, uppercase}}',
  },
  {
    id: 'placeholders-i18next-single-braces',
    expected: [],
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hi {name}',
  },
  {
    id: 'placeholders-icu-simple',
    expected: ['count', 'name'],
    capability: 'placeholders',
    family: 'icu',
    message: 'Hello {name}, you have {count, number}',
  },
  {
    id: 'placeholders-icu-plural',
    expected: ['count'],
    capability: 'placeholders',
    family: 'icu',
    message: '{count, plural, =0 {Empty} one {1 file} other {# files}}',
  },
  {
    id: 'placeholders-icu-select',
    expected: ['g', 'name'],
    capability: 'placeholders',
    family: 'icu',
    message: '{g, select, male {{name} is here} other {they are here}}',
  },
  {
    id: 'placeholders-icu-nested',
    expected: ['n', 'name'],
    capability: 'placeholders',
    family: 'icu',
    message: '{n, plural, one {{name} left} other {{name} and # others left}}',
  },
  {
    id: 'placeholders-icu-quoted',
    expected: ['name'],
    capability: 'placeholders',
    family: 'icu',
    message: 'Use \'{name}\' with {name}',
  },
  {
    id: 'placeholders-braces-named',
    expected: ['name'],
    capability: 'placeholders',
    family: 'braces',
    message: 'Hello {name}',
  },
  {
    id: 'placeholders-braces-positional',
    expected: ['0'],
    capability: 'placeholders',
    family: 'braces',
    message: 'Hi {0} < 5',
  },
  {
    id: 'placeholders-fluent-var',
    expected: ['name'],
    capability: 'placeholders',
    family: 'fluent',
    message: 'Hello { $name }',
  },
  {
    id: 'placeholders-fluent-two-vars',
    expected: ['name', 'user-name'],
    capability: 'placeholders',
    family: 'fluent',
    message: 'Hi { $user-name }, welcome back { $name }',
  },
  {
    id: 'placeholders-polyglot-name',
    expected: ['name'],
    capability: 'placeholders',
    family: 'polyglot',
    message: 'Hello %{name}',
  },
  {
    id: 'placeholders-polyglot-two',
    expected: ['count', 'user'],
    capability: 'placeholders',
    family: 'polyglot',
    message: 'You have %{count} items for %{user}',
  },
  {
    id: 'placeholders-gravity-name',
    expected: ['name'],
    capability: 'placeholders',
    family: 'gravity',
    message: 'Hello {{name}}',
  },
  {
    id: 'placeholders-gravity-two',
    expected: ['count', 'name'],
    capability: 'placeholders',
    family: 'gravity',
    message: 'Hi {{name}}, you have {{count}}',
  },
  {
    id: 'placeholders-laravel-name',
    expected: ['name'],
    capability: 'placeholders',
    family: 'colon',
    message: 'Hello :name',
  },
  {
    id: 'placeholders-angular-name',
    expected: ['NAME'],
    capability: 'placeholders',
    family: 'angular',
    message: 'Hello {$NAME}',
  },

  // Syntax validity. Only ICU adapters have an x18n validator to compare against.
  {
    id: 'syntax-icu-valid-argument',
    expected: true,
    capability: 'syntax',
    family: 'icu',
    message: 'Hello {name}',
  },
  {
    id: 'syntax-icu-valid-plural',
    expected: true,
    capability: 'syntax',
    family: 'icu',
    message: '{n, plural, one {# item} other {# items}}',
  },
  {
    id: 'syntax-icu-valid-quoted',
    expected: true,
    capability: 'syntax',
    family: 'icu',
    message: 'Use \'{name}\' with {name}',
  },
  {
    id: 'syntax-icu-valid-doubled-apostrophe',
    expected: true,
    capability: 'syntax',
    family: 'icu',
    message: 'it\'\'s {name}',
  },
  {
    id: 'syntax-icu-unclosed-brace',
    expected: false,
    capability: 'syntax',
    family: 'icu',
    message: 'Hello {name',
  },
  {
    id: 'syntax-icu-plural-without-other',
    expected: false,
    capability: 'syntax',
    family: 'icu',
    message: '{n, plural, one {x}}',
  },
  {
    id: 'syntax-icu-bare-closing-brace',
    expected: true,
    capability: 'syntax',
    family: 'icu',
    message: 'a } b',
  },
]
