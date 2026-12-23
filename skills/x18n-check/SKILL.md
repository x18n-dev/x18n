---
name: x18n-check
description: Run `x18n check` and fix what it reports - missing keys and translations, placeholder mismatches, invalid message syntax, unused keys, glossary violations. Use when the user asks to check, lint or fix translations, when `x18n check` fails locally or in CI, or before opening a PR that touches locale files or translation keys.
---

# Check and fix translations

`x18n check` reports broken, untranslated and unused messages, like `tsc --noEmit` for i18n. Run it, fix the routine problems, and bring the rest to the user. Change locale files only through the `x18n` CLI (`set`, `apply`, `rename`, `delete`), never by hand. The `x18n` skill covers those commands.

If the project has no x18n setup yet, use the `x18n-setup` skill first.

## Decisions belong to the user

Before you act on one of these, stop and ask, with your recommendation and the facts you found. Batch the questions into one message.

- deleting keys reported as unused, since keys built at runtime look unused too
- a glossary term and its translation per locale
- changing the severity of a check in the `checks` map of the config, such as `'x18n:unused-key': 'error'` or `'x18n:glossary': 'warning'`
- making warnings fail CI with `--strict` or `--max-warnings <n>`

## Loop

1. Run `x18n check --json`. Read `data.projects[].summary` for the counts and `diagnostics` for the problems. Group the diagnostics by `code` and `severity`. **Done when** you know the count per check, errors first.
2. Fix the errors, check by check, with the table below. Re-run only that check to confirm: `x18n check --only x18n:placeholder-mismatch --json`. **Done when** the summary shows no errors, or each remaining error waits on a user decision.
3. Fix the warnings you can fix without a decision, such as missing translations. **Done when** the remaining warnings each need a decision.
4. Ask the user about the remaining diagnostics in one message: list them by check, with your recommendation for each. Apply what they decide.
5. Run `x18n check --json` again and report the result. **Done when** `x18n check` exits with code 0, or every remaining diagnostic is one the user chose to keep.

## Fixes per check

| Check (`code`) | Fix |
| --- | --- |
| `x18n:missing-key` | A usage names a key the source locale lacks. If it is a typo, fix the usage to an existing key (`x18n keys` lists them). Else add it: `x18n set <key> --value <text> --json`. |
| `x18n:missing-translation`, `x18n:empty-translation` | Translate: `x18n prompt translate --to <locale> --limit 50`, write the result to a file, then `x18n apply <file> --json`. Follow `nextCursor` when the prompt reports more keys. |
| `x18n:placeholder-mismatch` | Rewrite the target value with every placeholder of the source: `x18n set <key> --locale <locale> --value <text> --json`. |
| `x18n:param-mismatch` | A call passes other params than the source message's placeholders read. Fix the call, or the source message with `x18n set`. Ask when it is unclear which one is wrong. |
| `x18n:invalid-syntax` | Fix the message syntax (ICU braces, linked messages) with `x18n set`. When a linked message does not exist, fix the link or add that key. |
| `x18n:key-conflict` | A key is both a message and a parent, or is defined twice in one locale. Ask which one to keep, then `x18n rename` or `x18n delete` with `--dry-run` first. |
| `x18n:unused-key` | Show the list from `x18n keys --unused --json` and delete only the keys the user confirms: `x18n delete <key> --dry-run --json`, then without `--dry-run`. When the user wants them all gone, `x18n delete --unused --dry-run --json` first. Keys built at runtime go in `usage.keysInUse` in the config instead. |
| `x18n:redundant-translation` | The message repeats what its fallback locale (`localeFallbacks`) already says. Delete it with `x18n delete <key> --locale <locale> --dry-run` first, then without `--dry-run`. |
| `x18n:glossary` | Rewrite the message with the term from the glossary (`x18n doctor --json` lists it under `config.glossary`), with `x18n set`. For many messages: `x18n prompt translate --to <locale> --check x18n:glossary`. |
| `x18n:stale-translation`, `x18n:identical-to-source` | Re-translate: `x18n prompt translate --to <locale> --check x18n:stale-translation,x18n:identical-to-source --limit 50`, then `x18n apply <file> --json`. The prompt shows what was reported for each value. Leave out values that are right as they are, such as a word that is the same in both languages, and list them for the user. |
| `x18n:locale-code-conflict`, `x18n:dynamic-key`, `x18n:key-style`, `x18n:hard-string` | Report them. Fix only when the user asks; `x18n:hard-string` is fixed with `x18n extract`, or silenced with an `x18n-ignore` control comment when the string is not UI text. |

After a batch of fixes, check only what you touched: `x18n check --only x18n:placeholder-mismatch,x18n:invalid-syntax,x18n:glossary --locale de --json`.

## CI

`x18n check` exits with code 1 on errors, so CI fails on broken keys without more setup. Warnings do not fail it unless the project uses `--strict` or `--max-warnings <n>`. For pull request annotations, use `x18n check --reporter x18n:github --reporter x18n:pretty`. Change none of this without asking.
