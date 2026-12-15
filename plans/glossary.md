# Glossary

Use these names in code, docs and UI. Avoid the "not" column.

| Term | Meaning | Not |
| --- | --- | --- |
| **Project** | One i18n setup with one root, one config and one set of locales. A monorepo can have many. | workspace (that is the editor's word), app |
| **Host** | The object that gives a project file access, globbing, watching and caching. | adapter, driver, fs |
| **Locale** | A locale code exactly as written in paths and files (`en`, `zh_CN`). Never normalized. | language, lang (except in i18n-ally migration text) |
| **Source locale** | The locale that is the source of truth for checks and prompts. | base, default language |
| **Display locale** | The locale shown in annotations and hovers. Per user. | |
| **Required locale** | A **Locale** that a **Project** explicitly requires. At least one **Resource** in the project must use that exact code. | |
| **Resource** | A file, or a block inside a file, that holds messages for one locale and one namespace. | locale file (fine in prose for users), dictionary |
| **Namespace** | A named group of keys, usually from a file name. | scope (that is a code region) |
| **Layer** | Where a message lives: `global` for a resource the whole project reads, `file` for a resource only its host source file reads. Orthogonal to namespace. | scope (that is a code region), level |
| **Key** | The canonical id of a message: namespace plus path. String form `ns:a.b.c`. With `keySeparator: false` the path is one literal segment (`Welcome back.`). | keypath, id |
| **Message** | The value of one key in one locale. | translation (fine for non-source locales in prose), string |
| **Translation state** | How far a message got, as its format says: `translated`, `needs-review` or `reviewed` (XLIFF `state`, PO `fuzzy`). Not the state of a review thread. | review state, status |
| **Usage** | One occurrence of a key in source code. | reference, occurrence |
| **Param** | A named value a translate call passes to its message (`name` in `t('greet', { name })`), which a placeholder reads. | argument, variable |
| **Prefix usage** | A dynamic usage with a static prefix (`t(`pages.${id}.title`)`). It makes every key under the prefix "possibly" used. | partial key |
| **Callee set** | The names that count as translate calls in a file: declared names, same-file aliases, wrappers, typed params. | |
| **Subtree rename** | Renaming a parent node, which renames every key under it. | prefix rename (fine in UI labels) |
| **Scope** | A region of source code with a default namespace or key prefix. | |
| **Hard string** | Text in source code that should probably be a message. | |
| **Plugin** | An object that contributes capabilities through the plugin API. | framework, extension |
| **Preset** | A detected or listed group of plugins for one library. | framework |
| **Capability** | One kind of contribution: manifest reader, locale finder, format, scanner, extractor, check, reporter, placeholder syntax, message syntax, history provider, review store, translator. | |
| **Format** | Reads and writes one file format. | parser (only for the read half) |
| **Locale finder** | Finds resources. | loader |
| **Scanner** | Finds usages in source files. | detector |
| **Extractor** | Finds hard strings and builds replacements. | |
| **Check** | Produces diagnostics from project state. `x18n check` runs all checks. | rule (fine inside extraction scoring), lint |
| **History provider** | Reports when each message last changed, for stale translations. Git is the built-in one. | blame, freshness source |
| **Stale translation** | A target message that last changed before its source message did. | outdated key (fine in UI labels) |
| **Reporter** | Turns diagnostics and analysis into text output. | formatter |
| **Diagnostic** | One reported issue with a code, severity and optional fixes. | problem, error (unless severity is error) |
| **Baseline** | The committed file of known diagnostics (`.x18n/check-baseline.json`); `x18n check` then reports only new ones. | suppressions, allowlist |
| **Plan** | The side-effect-free result of planning edits: file changes plus decisions. | patch, diff |
| **Decision** | A question in a plan that a surface must answer before apply. | prompt (that word is for LLM prompts) |
| **In-place annotation** | Editor decoration that hides a key and shows its display-locale value. | inline translation |
| **Placeholder** | A part of a message that reads a param at runtime (`{name}`). | variable, token |
| **Template match** | A message whose fixed text and placeholders can account for the complete text seen in the app. For example, `你好{name}!` matches `你好世界!`. | |
| **Literal** | A part of a message that the syntax decodes to fixed text (`{'@'}` is `@`). A message with a placeholder, a plural list or a linked message is not fixed text. | escape sequence (that is one form of it) |
| **Static text** | The text a message renders when nothing in it needs runtime input. `Project.staticText` returns it, or nothing. | resolved value, rendered message |
| **Surface** | A user-facing layer on the core: CLI, LSP, extension, UI, MCP. | client, frontend |
| **Translate prompt** | The text that describes translation work for an agent or LLM. | |
| **Translator** | A capability that turns a batch of source messages into target values through a service or model. | engine, provider (that is the AI SDK's word) |
| **Translation run** | One execution of a translation job: calls, checks, retries, and the plan it returns. | job (that is the planned, uncalled part) |
| **Candidate** | A translator's value for one message that passed the message checks. | result, suggestion (that is a review) |
| **Machine-translated** | A message whose value a translator wrote and no human changed or approved since. | MT string, auto-translated |
| **Review** | One comment on one message: a `comment`, an `approve`, a `request-change` or a `suggestion`. | review comment (fine in UI labels), note |
| **Review thread** | The reviews of one message, oldest first, with a state from its open reviews. | conversation |
| **Review store** | Reads and writes the review file (`.x18n/reviews.yml`). The YAML one is built in. | |
