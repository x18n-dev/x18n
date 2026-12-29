<script setup lang="ts">
import type { ExtractDraft as Draft } from '../extract-drafts'
import { computed, ref, watch } from 'vue'
import FilePath from '../components/FilePath.vue'
import LocaleFlag from '../components/LocaleFlag.vue'
import MessageText from '../components/MessageText.vue'
import UiPage from '../components/ui/UiPage.vue'
import UiSection from '../components/ui/UiSection.vue'
import UiTooltip from '../components/ui/UiTooltip.vue'
import { describeProblem } from '../edit'
import { mergeDrafts } from '../extract-drafts'
import { t } from '../i18n'
import { backend, locales, projectName, useLive } from '../state'

const candidates = useLive(async (b, project) => ({ project, rows: await b.extractCandidates(project) }))
const table = useLive((b, project) => b.keys(project))
const existing = computed(() => new Map(table.value?.rows.map(row => [row.key, row])))

const drafts = ref<Draft[]>([])
const result = ref<{ count: number, files: number }>()
const failure = ref<string>()
// Ids of the rows handed to the last apply, so a refresh does not pass their edits to a copy that stayed behind.
const submitted = ref<readonly string[]>([])
// Candidates reload after every extraction; keep the picks and edited keys of the strings still left.
watch(projectName, () => {
  drafts.value = []
  submitted.value = []
  failure.value = undefined
  result.value = undefined
}, { flush: 'sync' })
watch(candidates, (list) => {
  if (list?.project !== projectName.value)
    return
  drafts.value = mergeDrafts(drafts.value, list?.rows ?? [], submitted.value)
  submitted.value = []
})

const byFile = computed(() => {
  const groups = new Map<string, Draft[]>()
  for (const draft of drafts.value) {
    const list = groups.get(draft.candidate.path) ?? []
    groups.set(draft.candidate.path, list)
    list.push(draft)
  }
  return [...groups]
})
const picked = computed(() => drafts.value.filter(d => d.picked))
const busy = ref(false)

async function extract(list: readonly Draft[]): Promise<void> {
  const items = list.map(({ candidate: c, key }) => ({
    path: c.path,
    range: c.range,
    original: c.original,
    key,
    context: c.context,
  }))
  const project = projectName.value
  // Set before the call: the refresh can arrive before this promise settles.
  submitted.value = list.map(draft => draft.id)
  failure.value = undefined
  result.value = undefined
  busy.value = true
  try {
    const applied = await backend.value!.extractSelected({ project, items })
    if (project !== projectName.value)
      return
    if (!applied.applied) {
      submitted.value = []
      failure.value = t('menu.failed', {
        message: applied.problems.map(describeProblem).join('; '),
      })
      return
    }
    result.value = { count: applied.keys.length, files: applied.changes.length }
  }
  catch (error) {
    if (project !== projectName.value)
      return
    submitted.value = []
    failure.value = t('menu.failed', {
      message: error instanceof Error
        ? error.message
        : String(error),
    })
  }
  finally {
    busy.value = false
  }
}

/** The draft reuses a key whose source message is not the string's text, which extraction keeps. */
function differs(draft: Draft): boolean {
  const source = table.value?.sourceLocale
  return source !== undefined && existing.value.get(draft.key)?.values[source] !== draft.candidate.value
}
</script>

<template>
  <UiPage>
    <header class="flex items-center gap-3 border-b border-base px-4 py-3">
      <p class="flex-auto color-muted">
        {{ t('extract.hint') }}
      </p>
      <span v-if="result" class="color-ok">{{ t('extract.done', result) }}</span>
      <button v-if="backend?.capabilities.write" class="btn-solid" :disabled="!picked.length || busy" @click="extract(picked)">
        {{ t('extract.apply', { count: picked.length }) }}
      </button>
    </header>
    <div v-if="failure" class="shrink-0 flex items-center gap-2 border-b border-base px-4 py-1.5 color-error" role="alert">
      <span class="i-ph-x-circle-duotone" />
      <span class="flex-auto color-base">{{ failure }}</span>
      <button class="btn-ghost h-7" @click="failure = undefined">
        {{ t('edit.dismiss') }}
      </button>
    </div>
    <p v-if="candidates && candidates.project === projectName && !drafts.length" class="px-4 py-3 color-muted">
      {{ t('extract.none') }}
    </p>
    <UiSection v-for="([path, list], i) in byFile" :key="path" :index="String(i + 1).padStart(2, '0')" :title="t('extract.strings', { count: list.length })">
      <template #aside>
        <FilePath :path="path" class="ms-2 flex-auto" />
        <button v-if="backend?.capabilities.write" class="btn-outline" :disabled="busy" @click="extract(list)">
          {{ t('extract.file') }}
        </button>
      </template>
      <div v-for="draft in list" :key="draft.id" class="grid grid-cols-[auto_3rem_1fr_20rem_auto] items-center gap-3 border-b border-base px-4 py-1.5 last:border-b-0">
        <label class="contents">
          <input v-model="draft.picked" type="checkbox" class="accent-[var(--x-fg)]" :disabled="!backend?.capabilities.write">
          <span class="text-end font-mono text-xs color-faint tabular-nums">{{ draft.candidate.line }}</span>
          <UiTooltip :text="draft.candidate.text">
            <span class="truncate">{{ draft.candidate.text }}</span>
          </UiTooltip>
        </label>
        <div class="flex items-center gap-2">
          <UiTooltip v-if="existing.get(draft.key)" always :text="t('extract.existing')" :delay="0" placement="bottom">
            <span
              class="i-ph-link-simple-duotone shrink-0 text-base"
              :class="differs(draft) ? 'color-warn' : 'color-info'"
              role="img"
              :aria-label="t('extract.existing')"
            />
            <template #content>
              <p class="text-xs color-muted">
                {{ t('extract.existing') }}
              </p>
              <p v-if="differs(draft)" class="text-xs color-warn">
                {{ t('extract.differs') }}
              </p>
              <div class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <template v-for="locale in locales" :key="locale.code">
                  <span class="flex items-center gap-1.5 font-mono"><LocaleFlag :code="locale.code" />{{ locale.code }}</span>
                  <MessageText :value="existing.get(draft.key)?.values[locale.code]" />
                </template>
              </div>
            </template>
          </UiTooltip>
          <UiTooltip v-else always :text="t('extract.new')" :delay="0" placement="bottom">
            <span class="i-ph-plus-circle-duotone shrink-0 text-base color-ok" role="img" :aria-label="t('extract.new')" />
          </UiTooltip>
          <UiTooltip v-if="draft.uncertain" always :text="t('extract.uncertain')" :delay="0" placement="bottom" align="right">
            <button type="button" class="i-ph-warning-circle-duotone shrink-0 text-base color-warn" :aria-label="t('extract.uncertain')" />
            <template #content>
              <p class="text-xs color-warn">
                {{ t('extract.uncertain') }}
              </p>
            </template>
          </UiTooltip>
          <!-- The slot stays empty on the other rows, so the key inputs line up down a file. -->
          <span v-else class="w-[18px] shrink-0" aria-hidden="true" />
          <input v-model="draft.key" class="input min-w-0 flex-auto font-mono text-xs" :readonly="!backend?.capabilities.write" :aria-label="t('extract.key')">
        </div>
        <button v-if="backend?.capabilities.write" class="btn-icon" :disabled="busy || !draft.key" :title="t('extract.one')" :aria-label="t('extract.one')" @click="extract([draft])">
          <span class="i-ph-hammer-duotone text-base" />
        </button>
      </div>
    </UiSection>
  </UiPage>
</template>
