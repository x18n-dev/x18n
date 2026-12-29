<script setup lang="ts">
import { computed } from 'vue'
import { NuxtLink } from '#components'
import { useRoute } from '#imports'
import { localeProblemCodes } from '../../../src/node/constants'
import CopyPrompt from '../../components/CopyPrompt.vue'
import LocaleFlag from '../../components/LocaleFlag.vue'
import MessageText from '../../components/MessageText.vue'
import UiPage from '../../components/ui/UiPage.vue'
import UiSection from '../../components/ui/UiSection.vue'
import UiTooltip from '../../components/ui/UiTooltip.vue'
import VirtualList from '../../components/VirtualList.vue'
import { useDiagnostics } from '../../diagnostics'
import { formatPercent, languageName, t } from '../../i18n'
import { keyRoute } from '../../links'
import { translatePrompt } from '../../prompt'
import { currentProject, isLocaleVisible, toggleLocale, useLive } from '../../state'

const route = useRoute()
const code = computed(() => String(route.params.locale))
const summary = computed(() => currentProject.value?.locales.find(l => l.code === code.value))
const isSource = computed(() => code.value === currentProject.value?.sourceLocale)

const table = useLive((b, project) => b.keys(project))
const { data: problemList, more: loadMoreProblems } = useDiagnostics(() => ({ codes: localeProblemCodes, locale: code.value }))

const missing = computed(() => (table.value?.rows ?? []).filter(r => r.missing.includes(code.value) && r.values[code.value] === undefined))
const empty = computed(() => (table.value?.rows ?? []).filter(r => r.missing.includes(code.value) && r.values[code.value] !== undefined))
const needsReview = computed(() => (table.value?.rows ?? []).filter(r => r.states[code.value] === 'needs-review' && !r.outdated.includes(code.value)))
const reviewed = computed(() => (table.value?.rows ?? []).filter(r => r.states[code.value] === 'reviewed' && !r.outdated.includes(code.value)))
const outdated = computed(() => (table.value?.rows ?? []).filter(r => r.outdated.includes(code.value)))
const hasStates = computed(() => (currentProject.value?.locales ?? []).some(l => l.reviewed + l.needsReview > 0))
const bar = computed(() => {
  const locale = summary.value
  if (!locale)
    return []
  const states = hasStates.value && locale.code !== currentProject.value?.sourceLocale
  const share = (count: number): number => locale.total === 0
    ? 0
    : (count / locale.total) * 100
  const reviewed = states
    ? share(locale.reviewed)
    : 0
  const needsReview = share(locale.needsReview)
  const outdatedShare = share(locale.outdated)
  const plain = Math.max(0, locale.translated - locale.outdated - locale.reviewed - locale.needsReview)
  const untranslated = share(locale.missing + locale.empty)
  const missing = [
    locale.missing
      ? t('overview.missingCount', { count: locale.missing })
      : '',
    locale.empty
      ? t('overview.emptyCount', { count: locale.empty })
      : '',
  ].filter(Boolean).join(t('overview.separator'))
  return [
    { class: 'bg-inverse', width: reviewed, tooltip: `${t('state.reviewed')}: ${locale.reviewed} (${formatPercent(reviewed)})` },
    {
      class: states ? 'bg-[var(--x-faint)]' : 'bg-inverse',
      width: Math.max(0, locale.percent - outdatedShare - reviewed - needsReview),
      tooltip: `${t('state.translated')}: ${plain} (${formatPercent(share(plain))})`,
    },
    { class: 'bg-[var(--x-info)]', width: needsReview, tooltip: `${t('state.needsReview')}: ${locale.needsReview} (${formatPercent(needsReview)})` },
    { class: 'bg-[var(--x-warn)]', width: outdatedShare, tooltip: `${t('overview.outdated', { count: locale.outdated })} (${formatPercent(outdatedShare)})` },
    { width: untranslated, stripe: true, tooltip: `${missing} (${formatPercent(untranslated)})` },
  ]
})
const problems = computed(() => problemList.value?.items ?? [])

function showInGrid(): void {
  if (!isLocaleVisible(code.value))
    toggleLocale(code.value)
}
</script>

<template>
  <UiPage>
    <header class="grid gap-4 border-b border-base px-4 py-5">
      <div class="flex items-end gap-3">
        <div class="grid gap-1">
          <span class="label">{{ t('locale.label') }}</span>
          <h1 class="flex items-center gap-3 font-mono text-2xl font-medium">
            <LocaleFlag :code="code" />
            {{ code }}
          </h1>
        </div>
        <span v-if="summary" class="pb-1 color-muted">{{ languageName(code) ?? summary.displayName }}</span>
        <span v-if="isSource" class="badge mb-1.5">{{ t('overview.source') }}</span>
        <div class="ms-auto flex items-center gap-3">
          <NuxtLink :to="{ path: '/keys', query: { missing: code } }" class="btn-outline" @click="showInGrid">
            <span class="i-ph-table-duotone" /> {{ t('locale.openInGrid') }}
          </NuxtLink>
          <CopyPrompt v-if="!isSource" :text="translatePrompt([{ locale: code, stale: outdated.length > 0 }])" :label="outdated.length ? t('prompt.copyStale') : t('prompt.copy')" :hint="outdated.length ? t('prompt.staleHint') : t('prompt.hint')" />
        </div>
      </div>
      <div v-if="summary" class="grid gap-1.5">
        <span class="h-2 flex border border-strong">
          <UiTooltip
            v-for="(part, i) in bar"
            :key="i"
            :text="part.tooltip"
            always
            class="h-full"
            :style="{ width: `${part.width}%` }"
          >
            <span
              class="block h-full w-full"
              :class="part.class"
              :style="{ backgroundImage: part.stripe ? 'repeating-linear-gradient(135deg, var(--x-faint) 0 1px, transparent 1px 4px)' : undefined }"
            />
          </UiTooltip>
        </span>
        <span class="font-mono text-xs color-muted tabular-nums">{{ t('locale.progress', { translated: summary.translated, total: summary.total, percent: formatPercent(summary.percent) }) }}</span>
      </div>
      <p v-else-if="currentProject" class="color-muted">
        {{ t('locale.notFound') }}
      </p>
    </header>

    <UiSection v-if="missing.length" index="01" :title="t('locale.missing', { count: missing.length })">
      <VirtualList :items="missing" :estimate="33" :get-key="row => row.key">
        <template #default="{ item: row }">
          <NuxtLink :to="keyRoute(row.key, row.file)" class="ui-focus-inset grid grid-cols-[minmax(0,20rem)_1fr] items-baseline gap-4 border-b border-base px-4 py-1.5 transition-colors hover:bg-hover">
            <span class="truncate font-mono text-xs">{{ row.key }}</span>
            <span class="truncate color-muted"><MessageText :value="row.values[currentProject?.sourceLocale ?? '']" inline /></span>
          </NuxtLink>
        </template>
      </VirtualList>
    </UiSection>

    <UiSection v-if="empty.length" index="02" :title="t('locale.empty', { count: empty.length })">
      <VirtualList :items="empty" :estimate="33" :get-key="row => row.key">
        <template #default="{ item: row }">
          <NuxtLink :to="keyRoute(row.key, row.file)" class="ui-focus-inset grid grid-cols-[minmax(0,20rem)_1fr] items-baseline gap-4 border-b border-base px-4 py-1.5 transition-colors hover:bg-hover">
            <span class="truncate font-mono text-xs">{{ row.key }}</span>
            <span class="truncate color-muted"><MessageText :value="row.values[currentProject?.sourceLocale ?? '']" inline /></span>
          </NuxtLink>
        </template>
      </VirtualList>
    </UiSection>

    <UiSection v-if="needsReview.length" index="03" :title="`${t('state.needsReview')} (${needsReview.length})`">
      <VirtualList :items="needsReview" :estimate="33" :get-key="row => row.key">
        <template #default="{ item: row }">
          <NuxtLink :to="keyRoute(row.key, row.file)" class="ui-focus-inset grid grid-cols-[minmax(0,20rem)_1fr] items-baseline gap-4 border-b border-base px-4 py-1.5 transition-colors hover:bg-hover">
            <span class="truncate font-mono text-xs">{{ row.key }}</span>
            <span class="truncate color-muted"><MessageText :value="row.values[code]" inline /></span>
          </NuxtLink>
        </template>
      </VirtualList>
    </UiSection>

    <UiSection v-if="reviewed.length" index="04" :title="`${t('state.reviewed')} (${reviewed.length})`">
      <VirtualList :items="reviewed" :estimate="33" :get-key="row => row.key">
        <template #default="{ item: row }">
          <NuxtLink :to="keyRoute(row.key, row.file)" class="ui-focus-inset grid grid-cols-[minmax(0,20rem)_1fr] items-baseline gap-4 border-b border-base px-4 py-1.5 transition-colors hover:bg-hover">
            <span class="truncate font-mono text-xs">{{ row.key }}</span>
            <span class="truncate color-muted"><MessageText :value="row.values[code]" inline /></span>
          </NuxtLink>
        </template>
      </VirtualList>
    </UiSection>

    <UiSection v-if="outdated.length" index="05" :title="t('locale.outdated', { count: outdated.length })">
      <VirtualList :items="outdated" :estimate="33" :get-key="row => row.key">
        <template #default="{ item: row }">
          <NuxtLink :to="keyRoute(row.key, row.file)" class="ui-focus-inset grid grid-cols-[minmax(0,20rem)_1fr_1fr] items-center gap-4 border-b border-base px-4 py-1.5 transition-colors hover:bg-hover">
            <span class="flex min-w-0 items-center gap-2 font-mono text-xs">
              <span class="i-ph-clock-counter-clockwise-duotone shrink-0 color-warn" />
              <span class="truncate">{{ row.key }}</span>
            </span>
            <span class="truncate"><MessageText :value="row.values[currentProject?.sourceLocale ?? '']" inline /></span>
            <span class="truncate color-muted"><MessageText :value="row.values[code]" inline /></span>
          </NuxtLink>
        </template>
      </VirtualList>
    </UiSection>

    <UiSection v-if="problems.length" index="06" :title="t('locale.problems', { count: problemList?.total ?? 0 })">
      <VirtualList :items="problems" :estimate="33" @end="loadMoreProblems">
        <template #default="{ item: d }">
          <component
            :is="d.key ? NuxtLink : 'div'"
            :to="d.key ? keyRoute(d.key, d.file) : undefined"
            class="flex items-center gap-2 border-b border-base px-4 py-1.5"
            :class="d.key && 'transition-colors hover:bg-hover'"
          >
            <span :class="d.severity === 'error' ? 'i-ph-x-circle-duotone color-error' : 'i-ph-warning-duotone color-warn'" />
            <span class="font-mono text-xs color-muted">{{ d.code }}</span>
            <span v-if="d.key" class="font-mono text-xs">{{ d.key }}</span>
            <span class="flex-auto truncate">{{ d.message }}</span>
          </component>
        </template>
      </VirtualList>
    </UiSection>

    <p v-if="summary && table && !missing.length && !empty.length && !needsReview.length && !reviewed.length && !outdated.length && !problems.length" class="flex items-center gap-2 px-4 py-3 color-ok">
      <span class="i-ph-check-circle-duotone" /> {{ t('locale.complete') }}
    </p>
  </UiPage>
</template>
