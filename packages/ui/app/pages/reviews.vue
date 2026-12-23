<script setup lang="ts">
import type { ReviewState } from '@x18n/core'
import { computed, ref } from 'vue'
import { NuxtLink } from '#components'
import LayerHeader from '../components/LayerHeader.vue'
import LocaleFlag from '../components/LocaleFlag.vue'
import MessageText from '../components/MessageText.vue'
import ReviewThread from '../components/ReviewThread.vue'
import UiPage from '../components/ui/UiPage.vue'
import UiToggle from '../components/ui/UiToggle.vue'
import { t } from '../i18n'
import { layerRows } from '../layer-rows'
import { keyIdentity, keyRoute } from '../links'
import { reviewStates } from '../review'
import { currentProject, useLive, visibleLocales } from '../state'

const threads = useLive((b, project) => b.reviews(project))
const table = useLive((b, project) => b.keys(project))
const values = computed(() => new Map((table.value?.rows ?? []).map(row => [
  keyIdentity(row.key, row.file),
  row.values,
])))
const showResolved = ref(false)
const state = ref<ReviewState>()

const shown = computed(() => (threads.value ?? []).filter(thread =>
  (showResolved.value || thread.state !== undefined)
  && visibleLocales.value.some(l => l.code === thread.locale)))
const states = computed(() => {
  const counts = new Map<ReviewState, number>()
  for (const thread of shown.value) {
    if (thread.state)
      counts.set(thread.state, (counts.get(thread.state) ?? 0) + 1)
  }
  return [...counts]
})
const rows = computed(() => shown.value.filter(thread => !state.value || thread.state === state.value))
const collapsed = ref(new Set<string>())

function toggleSection(id: string): void {
  const next = new Set(collapsed.value)
  if (!next.delete(id))
    next.add(id)
  collapsed.value = next
}

const threadRows = computed(() => layerRows('reviews', rows.value, thread => thread.file, thread => `review:${keyIdentity(thread.key, thread.file)}:${thread.locale}`, collapsed.value))
</script>

<template>
  <UiPage>
    <p v-if="currentProject?.reviews === undefined" class="border-b border-base px-4 py-3 color-muted">
      {{ t('review.off') }}
    </p>
    <template v-else-if="threads">
      <div class="flex flex-wrap items-center gap-2 border-b border-base px-4 py-3">
        <button type="button" class="btn h-7" :class="state ? 'btn-ghost' : 'border-strong'" @click="state = undefined">
          {{ t('review.all', { count: shown.length }) }}
        </button>
        <button
          v-for="[s, count] in states"
          :key="s"
          type="button"
          class="btn h-7 text-xs"
          :class="state === s ? 'border-strong' : 'btn-ghost'"
          @click="state = s"
        >
          <span :class="[reviewStates[s].icon, reviewStates[s].color]" />
          {{ t(reviewStates[s].label) }} <span class="tabular-nums color-muted">{{ count }}</span>
        </button>
        <span class="flex-auto" />
        <UiToggle v-model="showResolved">
          {{ t('review.showResolved') }}
        </UiToggle>
      </div>

      <div v-if="!rows.length" class="grid justify-items-center gap-2 border-b border-base px-4 py-12 color-muted">
        <span class="i-ph-chat-circle-dots-duotone text-2xl color-faint" />
        {{ t('review.empty') }}
      </div>
      <template v-for="row in threadRows" :key="row.key">
        <LayerHeader v-if="row.type === 'section'" :file="row.file" :count="row.count" :open="!collapsed.has(row.id)" @toggle="toggleSection(row.id)" />
        <article v-else class="grid grid-cols-[minmax(0,18rem)_1fr] gap-6 border-b border-base px-4 py-4 max-md:grid-cols-1" :data-thread="`${row.item.key}:${row.item.locale}:${row.item.file ?? ''}`">
          <div class="grid content-start gap-2">
            <div class="flex items-center gap-2">
              <NuxtLink :to="keyRoute(row.item.key, row.item.file)" class="focus-ring truncate font-mono text-xs font-medium hover:underline" :title="row.item.key">
                {{ row.item.key }}
              </NuxtLink>
              <span class="flex-auto" />
              <span v-if="row.item.state" class="badge shrink-0 gap-1 border-current" :class="reviewStates[row.item.state].color">
                <span :class="reviewStates[row.item.state].icon" /> {{ t(reviewStates[row.item.state].label) }}
              </span>
            </div>
            <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 text-sm">
              <template v-if="currentProject && row.item.locale !== currentProject.sourceLocale">
                <dt class="inline-flex items-center gap-1.5 font-mono text-xs color-muted">
                  <LocaleFlag :code="currentProject.sourceLocale" />{{ currentProject.sourceLocale }}
                </dt>
                <dd class="min-w-0 color-muted">
                  <MessageText :value="values.get(keyIdentity(row.item.key, row.item.file))?.[currentProject.sourceLocale]" />
                </dd>
              </template>
              <dt class="inline-flex items-center gap-1.5 font-mono text-xs">
                <LocaleFlag :code="row.item.locale" />{{ row.item.locale }}
              </dt>
              <dd class="min-w-0">
                <MessageText :value="values.get(keyIdentity(row.item.key, row.item.file))?.[row.item.locale]" />
              </dd>
            </dl>
          </div>
          <ReviewThread :thread="row.item" :current="values.get(keyIdentity(row.item.key, row.item.file))?.[row.item.locale]" />
        </article>
      </template>
    </template>
  </UiPage>
</template>
