import type { RuntimeFamily } from '../adapters/types'

type MessageCapability = 'placeholders' | 'static' | 'syntax'

export interface MessageCase {
  readonly id: string
  readonly capability: MessageCapability
  /** Restrict the case to one library family. Omitted cases run against every adapter that supports the capability. */
  readonly family?: RuntimeFamily | undefined
  readonly message: string
  readonly locale?: string | undefined
}

export const messageCases: readonly MessageCase[] = [
  // Static text: the message has no runtime input, and x18n should decode it to the same text.
  {
    id: 'static-plain',
    capability: 'static',
    message: 'Hello world',
  },
  {
    id: 'static-key-equals-value',
    capability: 'static',
    message: 'message',
  },
  {
    id: 'static-vue-literal-at',
    capability: 'static',
    family: 'vue-i18n',
    message: 'hello{\'@\'}example.com',
  },
  {
    id: 'static-vue-escape-at',
    capability: 'static',
    family: 'vue-i18n',
    message: 'hello\\@example.com',
  },
  {
    id: 'static-vue-literal-pipe',
    capability: 'static',
    family: 'vue-i18n',
    message: 'a{\'|\'}b',
  },
  {
    id: 'static-vue-literal-quote',
    capability: 'static',
    family: 'vue-i18n',
    message: 'say {\'"\'}hi{\'"\'}',
  },
  {
    id: 'static-vue-literal-unicode',
    capability: 'static',
    family: 'vue-i18n',
    message: 'a{\'\\u0041\'}b',
  },
  {
    id: 'static-vue-spaced-literal',
    capability: 'static',
    family: 'vue-i18n',
    message: 'a{ \'@\' }b',
  },
  {
    id: 'static-icu-quoted-placeholder',
    capability: 'static',
    family: 'icu',
    message: 'Use \'{name}\' here',
  },
  {
    id: 'static-icu-doubled-apostrophe',
    capability: 'static',
    family: 'icu',
    message: 'it\'\'s fine',
  },
  {
    id: 'static-icu-quoted-tag',
    capability: 'static',
    family: 'icu',
    message: 'Use \'<b>\' tag',
  },

  // Placeholder extraction.
  {
    id: 'placeholders-vue-named',
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'Hello {name}, you have {count}',
  },
  {
    id: 'placeholders-vue-list',
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'Hi {0} < 5',
  },
  {
    id: 'placeholders-vue-literal-and-name',
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'a{\'@\'}b {name}',
  },
  {
    id: 'placeholders-vue-escaped',
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'hello\\@example.com',
  },
  {
    id: 'placeholders-vue-plural',
    capability: 'placeholders',
    family: 'vue-i18n',
    message: '{count} item | {count} items',
  },
  {
    id: 'placeholders-vue-linked',
    capability: 'placeholders',
    family: 'vue-i18n',
    message: 'Hi {name} @:other',
  },
  {
    id: 'placeholders-i18next-name',
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hello {{name}}',
  },
  {
    id: 'placeholders-i18next-unescaped',
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hello {{- raw}}',
  },
  {
    id: 'placeholders-i18next-path',
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hello {{user.name}}',
  },
  {
    id: 'placeholders-i18next-format',
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hi {{name, uppercase}}',
  },
  {
    id: 'placeholders-i18next-single-braces',
    capability: 'placeholders',
    family: 'i18next',
    message: 'Hi {name}',
  },
  {
    id: 'placeholders-icu-simple',
    capability: 'placeholders',
    family: 'icu',
    message: 'Hello {name}, you have {count, number}',
  },
  {
    id: 'placeholders-icu-plural',
    capability: 'placeholders',
    family: 'icu',
    message: '{count, plural, =0 {Empty} one {1 file} other {# files}}',
  },
  {
    id: 'placeholders-icu-select',
    capability: 'placeholders',
    family: 'icu',
    message: '{g, select, male {{name} is here} other {they are here}}',
  },
  {
    id: 'placeholders-icu-nested',
    capability: 'placeholders',
    family: 'icu',
    message: '{n, plural, one {{name} left} other {{name} and # others left}}',
  },
  {
    id: 'placeholders-icu-quoted',
    capability: 'placeholders',
    family: 'icu',
    message: 'Use \'{name}\' with {name}',
  },
  {
    id: 'placeholders-braces-named',
    capability: 'placeholders',
    family: 'braces',
    message: 'Hello {name}',
  },
  {
    id: 'placeholders-braces-positional',
    capability: 'placeholders',
    family: 'braces',
    message: 'Hi {0} < 5',
  },
  {
    id: 'placeholders-fluent-var',
    capability: 'placeholders',
    family: 'fluent',
    message: 'Hello { $name }',
  },
  {
    id: 'placeholders-fluent-two-vars',
    capability: 'placeholders',
    family: 'fluent',
    message: 'Hi { $user-name }, welcome back { $name }',
  },
  {
    id: 'placeholders-polyglot-name',
    capability: 'placeholders',
    family: 'polyglot',
    message: 'Hello %{name}',
  },
  {
    id: 'placeholders-polyglot-two',
    capability: 'placeholders',
    family: 'polyglot',
    message: 'You have %{count} items for %{user}',
  },
  {
    id: 'placeholders-gravity-name',
    capability: 'placeholders',
    family: 'gravity',
    message: 'Hello {{name}}',
  },
  {
    id: 'placeholders-gravity-two',
    capability: 'placeholders',
    family: 'gravity',
    message: 'Hi {{name}}, you have {{count}}',
  },
  {
    id: 'placeholders-laravel-name',
    capability: 'placeholders',
    family: 'colon',
    message: 'Hello :name',
  },
  {
    id: 'placeholders-angular-name',
    capability: 'placeholders',
    family: 'angular',
    message: 'Hello {$NAME}',
  },

  // Syntax validity. Only ICU adapters have an x18n validator to compare against.
  {
    id: 'syntax-icu-valid-argument',
    capability: 'syntax',
    family: 'icu',
    message: 'Hello {name}',
  },
  {
    id: 'syntax-icu-valid-plural',
    capability: 'syntax',
    family: 'icu',
    message: '{n, plural, one {# item} other {# items}}',
  },
  {
    id: 'syntax-icu-valid-quoted',
    capability: 'syntax',
    family: 'icu',
    message: 'Use \'{name}\' with {name}',
  },
  {
    id: 'syntax-icu-valid-doubled-apostrophe',
    capability: 'syntax',
    family: 'icu',
    message: 'it\'\'s {name}',
  },
  {
    id: 'syntax-icu-unclosed-brace',
    capability: 'syntax',
    family: 'icu',
    message: 'Hello {name',
  },
  {
    id: 'syntax-icu-plural-without-other',
    capability: 'syntax',
    family: 'icu',
    message: '{n, plural, one {x}}',
  },
  {
    id: 'syntax-icu-bare-closing-brace',
    capability: 'syntax',
    family: 'icu',
    message: 'a } b',
  },
]
