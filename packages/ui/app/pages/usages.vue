<script setup lang="ts">
import type { Fix } from '@x18n/core'
import type { UnusedDeletionView, UsageView } from '../../src/node/types'
import { computed, ref } from 'vue'
import { NuxtLink } from '#components'
import CodeSnippet from '../components/CodeSnippet.vue'
import FilePath from '../components/FilePath.vue'
import FixActions from '../components/FixActions.vue'
import KeyLink from '../components/KeyLink.vue'
import LayerHeader from '../components/LayerHeader.vue'
import UiPage from '../components/ui/UiPage.vue'
import UiSegmented from '../components/ui/UiSegmented.vue'
import VirtualList from '../components/VirtualList.vue'
import { t } from '../i18n'
import { layerRows } from '../layer-rows'
import { keyIdentity, keyRoute } from '../links'
import { backend, projectName, useLive } from '../state'

const analysis = useLive((b, project) => b.analysis(project))
const usages = useLive((b, project) => b.usages(project))

const tab = ref<'missing' | 'unused' | 'dynamic' | 'all'>('missing')
const filter = ref('')

const collapsed = ref(new Set<string>())

function toggleSection(id: string): void {
  const next = new Set(collapsed.value)
  if (!next.delete(id))
    next.add(id)
  collapsed.value = next
}

const missingGroups = computed(() => {
  const groups = new Map<string, { key: string, file: string | undefined, usages: UsageView[], fixes: Fix[] }>()
  const seenFixes = new Map<string, Set<string>>()
  for (const usage of analysis.value?.undefinedUsages ?? []) {
    const key = usage.key ?? usage.raw
    const id = `${usage.file ?? ''}\u0000${key}`
    const group = groups.get(id) ?? {
      key,
      file: usage.file,
      usages: [],
      fixes: [],
    }
    groups.set(id, group)
    group.usages.push(usage)
    const seen = seenFixes.get(id) ?? new Set<string>()
    seenFixes.set(id, seen)
    for (const fix of usage.fixes ?? []) {
      const fixId = `${fix.title}\u0000${JSON.stringify(fix.ops)}`
      if (!seen.has(fixId)) {
        seen.add(fixId)
        group.fixes.push(fix)
      }
    }
  }
  return Array.from(groups.values())
})
const missingRows = computed(() => layerRows('missing', missingGroups.value, group => group.file, group => `missing:${group.file ?? ''}:${group.key}`, collapsed.value))
const dynamic = computed(() => (usages.value ?? []).filter(u => u.dynamic !== false))
const dynamicRows = computed(() => layerRows('dynamic', dynamic.value, usage => usage.file, usage => `dynamic:${usage.path}:${usage.line}:${usage.column}:${usage.key ?? usage.raw}`, collapsed.value))
const all = computed(() => (usages.value ?? []).filter(u => !filter.value || u.path.includes(filter.value) || (u.key ?? u.raw).includes(filter.value)))
const allRows = computed(() => layerRows('all', all.value, usage => usage.file, usage => `all:${usage.path}:${usage.line}:${usage.column}:${usage.key ?? usage.raw}`, collapsed.value))
/** One row per unused message: the key and the file that owns it (none for the shared layer). */
const unused = computed(() => [
  ...(analysis.value?.unusedMessages ?? []),
]
  .sort((a, b) => a.key.localeCompare(b.key) || (a.file ?? '').localeCompare(b.file ?? '')))
const unusedRows = computed(() => layerRows('unused', unused.value, item => item.file, item => `unused:${keyIdentity(item.key, item.file)}`, collapsed.value))
const undefinedKeys = computed(() => new Set((analysis.value?.undefinedUsages ?? []).flatMap(u => u.key === undefined
  ? []
  : [u.key])))

// The bulk delete: a dry run first, then the write after the user confirms.
const deletion = ref<UnusedDeletionView>()
const deleted = ref<{ count: number, files: number }>()
const busy = ref(false)
const deletionFiles = computed(() => new Set(deletion.value?.deleted.flatMap(k => k.messages.map(m => m.path))).size)

async function planDeletion(): Promise<void> {
  busy.value = true
  deleted.value = undefined
  try {
    deletion.value = await backend.value!.deleteUnused({ project: projectName.value })
  }
  finally {
    busy.value = false
  }
}

async function confirmDeletion(): Promise<void> {
  busy.value = true
  try {
    const result = await backend.value!.deleteUnused({ project: projectName.value, confirm: true })
    deleted.value = { count: result.deleted.length, files: result.changes.length }
    deletion.value = undefined
  }
  finally {
    busy.value = false
  }
}

const tabs = computed(() => [
  {
    value: 'missing' as const,
    label: t('usages.missing', { count: missingGroups.value.length }),
  },
  {
    value: 'unused' as const,
    label: t('usages.unused', { count: unused.value.length }),
  },
  {
    value: 'dynamic' as const,
    label: t('usages.dynamic', { count: dynamic.value.length }),
  },
  {
    value: 'all' as const,
    label: t('usages.all', { count: usages.value?.length ?? 0 }),
  },
])
</script>

<template>
  <UiPage>
    <div class="flex flex-wrap items-center gap-3 border-b border-base px-4 py-3">
      <UiSegmented v-model="tab" :options="tabs" :label="t('nav.usages')" />
      <input v-if="tab === 'all'" v-model="filter" class="input w-72" :placeholder="t('usages.filter')" :aria-label="t('usages.filter')">
    </div>

    <template v-if="tab === 'missing'">
      <p class="border-b border-base px-4 py-2 text-xs color-muted">
        {{ t('usages.missingHint') }}
      </p>
      <VirtualList :items="missingRows" :estimate="160" :get-key="row => row.key">
        <template #default="{ item: row }">
          <LayerHeader v-if="row.type === 'section'" :file="row.file" :count="row.count" :open="!collapsed.has(row.id)" @toggle="toggleSection(row.id)" />
          <div v-else class="grid gap-2 border-b border-base px-4 py-3">
            <div class="flex items-center gap-2">
              <span class="font-mono font-medium color-error">{{ row.item.key }}</span>
              <span class="flex-auto" />
              <FixActions v-if="backend?.capabilities.write" :fixes="row.item.fixes" />
            </div>
            <div v-for="(usage, i) in row.item.usages" :key="i" class="grid gap-1">
              <FilePath :path="usage.path" :line="usage.line" :column="usage.column" />
              <CodeSnippet :usage="usage" />
            </div>
          </div>
        </template>
      </VirtualList>
    </template>

    <template v-else-if="tab === 'unused'">
      <div class="flex flex-wrap items-center gap-3 border-b border-base px-4 py-2">
        <p class="flex-auto text-xs color-muted">
          {{ t('usages.unusedHint') }}
        </p>
        <button v-if="backend?.capabilities.write && unused.length && !deletion" class="btn-outline ms-auto" :disabled="busy" @click="planDeletion">
          {{ t('usages.deleteUnused') }}
        </button>
      </div>
      <p v-if="deleted" class="border-b border-base px-4 py-2 text-xs" role="status">
        {{ t('usages.deleteDone', deleted) }}
      </p>
      <div v-if="deletion" class="grid gap-2 border-b border-base px-4 py-3 text-xs">
        <p v-if="deletion.deleted.length">
          {{ t('usages.deletePlan', { count: deletion.deleted.length, files: deletionFiles }) }}
        </p>
        <p v-else>
          {{ t('usages.deleteNone') }}
        </p>
        <template v-if="deletion.kept.length">
          <p class="color-muted">
            {{ t('usages.deleteKept', { count: deletion.kept.length }) }}
          </p>
          <div v-for="k in deletion.kept" :key="k.key" class="flex flex-wrap items-center gap-2 font-mono">
            <span>{{ k.key }}</span>
            <FilePath v-for="(usage, i) in k.usages" :key="i" :path="usage.path" :line="usage.line" :column="usage.column" />
          </div>
        </template>
        <p v-for="warning in deletion.warnings" :key="warning" class="color-warn">
          {{ warning }}
        </p>
        <div class="flex gap-2">
          <button v-if="deletion.deleted.length" class="btn-solid" :disabled="busy" @click="confirmDeletion">
            {{ t('usages.deleteConfirm', { count: deletion.deleted.length }) }}
          </button>
          <button class="btn-outline" :disabled="busy" @click="deletion = undefined">
            {{ t('usages.deleteCancel') }}
          </button>
        </div>
      </div>
      <VirtualList :items="unusedRows" :estimate="29" :get-key="row => row.key">
        <template #default="{ item: row }">
          <LayerHeader v-if="row.type === 'section'" :file="row.file" :count="row.count" :open="!collapsed.has(row.id)" @toggle="toggleSection(row.id)" />
          <NuxtLink v-else :to="keyRoute(row.item.key, row.item.file)" class="ui-focus-inset flex items-center gap-2 border-b border-base px-4 py-1.5 font-mono text-xs transition-colors hover:bg-hover">
            <span class="i-ph-ghost-duotone color-faint" />
            <span class="truncate">{{ row.item.key }}</span>
          </NuxtLink>
        </template>
      </VirtualList>
    </template>

    <template v-else-if="tab === 'dynamic'">
      <p class="border-b border-base px-4 py-2 text-xs color-muted">
        {{ t('usages.dynamicHint') }}
      </p>
      <VirtualList :items="dynamicRows" :estimate="140" :get-key="row => row.key">
        <template #default="{ item: row }">
          <LayerHeader v-if="row.type === 'section'" :file="row.file" :count="row.count" :open="!collapsed.has(row.id)" @toggle="toggleSection(row.id)" />
          <div v-else class="grid gap-1 border-b border-base px-4 py-3">
            <div class="flex items-center gap-2">
              <FilePath :path="row.item.path" :line="row.item.line" />
              <code class="font-mono text-xs color-info">{{ row.item.raw }}</code>
            </div>
            <CodeSnippet :usage="row.item" />
          </div>
        </template>
      </VirtualList>
    </template>

    <template v-else>
      <VirtualList :items="allRows" :estimate="29" :get-key="row => row.key">
        <template #default="{ item: row }">
          <LayerHeader v-if="row.type === 'section'" :file="row.file" :count="row.count" :open="!collapsed.has(row.id)" @toggle="toggleSection(row.id)" />
          <div v-else class="grid grid-cols-[minmax(0,22rem)_1fr] items-center gap-4 border-b border-base px-4 py-1 transition-colors hover:bg-hover">
            <FilePath :path="row.item.path" :line="row.item.line" />
            <div class="flex min-w-0 items-center gap-2">
              <KeyLink v-if="row.item.key" :key-name="row.item.key" :file="row.item.messageFile" />
              <span v-else class="truncate font-mono text-xs color-muted">{{ row.item.raw }}</span>
              <span v-if="row.item.key && !undefinedKeys.has(row.item.key) && row.item.messageFile !== row.item.file" class="shrink-0 text-[10px] color-faint">{{ row.item.messageFile ?? t('detail.sharedLayer') }}</span>
            </div>
          </div>
        </template>
      </VirtualList>
    </template>
  </UiPage>
</template>
