<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from '#imports'
import CopyPrompt from '../components/CopyPrompt.vue'
import DiagnosticRow from '../components/DiagnosticRow.vue'
import FixActions from '../components/FixActions.vue'
import UiPage from '../components/ui/UiPage.vue'
import VirtualList from '../components/VirtualList.vue'
import { useDiagnostics } from '../diagnostics'
import { t } from '../i18n'
import { fixPrompt } from '../prompt'
import { backend } from '../state'

const route = useRoute()
const router = useRouter()

const code = computed(() => typeof route.query.code === 'string'
  ? route.query.code
  : undefined)
// The server sends the diagnostics a page at a time, errors first: a large project has tens of thousands.
// The list mounts the rows in view and asks for the next page when its end comes into view.
const { data, more } = useDiagnostics(() => code.value === undefined
  ? {}
  : {
      codes: [code.value],
    })
const codes = computed(() => data.value?.byCode ?? [])
const all = computed(() => codes.value.reduce((sum, c) => sum + c.count, 0))
const rows = computed(() => data.value?.items ?? [])

function select(next: string | undefined): void {
  void router.replace({
    query: next
      ? { code: next }
      : {},
  })
}
</script>

<template>
  <UiPage v-if="data">
    <div class="flex flex-wrap items-center gap-2 border-b border-base px-4 py-3">
      <button type="button" class="btn h-7" :class="code ? 'btn-ghost' : 'border-strong'" @click="select(undefined)">
        {{ t('diagnostics.all', { count: all }) }}
      </button>
      <button
        v-for="c in codes"
        :key="c.code"
        type="button"
        class="btn h-7 font-mono text-xs"
        :class="code === c.code ? 'border-strong' : 'btn-ghost'"
        @click="select(c.code)"
      >
        <span :class="c.severity === 'error' ? 'i-ph-x-circle-duotone color-error' : 'i-ph-warning-duotone color-warn'" />
        {{ c.code }} <span class="tabular-nums color-muted">{{ c.count }}</span>
      </button>
      <span class="flex-auto" />
      <CopyPrompt v-if="rows.length" :text="fixPrompt(code)" :label="t('diagnostics.copyFix')" :hint="code ? t('diagnostics.fixCodeHint', { code }) : t('diagnostics.fixHint')" />
    </div>

    <p v-if="!rows.length" class="border-b border-base px-4 py-3 color-muted">
      {{ t('overview.clean') }}
    </p>
    <VirtualList :items="rows" :estimate="88" @end="more">
      <template #default="{ item: d }">
        <DiagnosticRow :diagnostic="d">
          <template v-if="backend?.capabilities.write" #actions>
            <FixActions :fixes="d.fixes" />
          </template>
        </DiagnosticRow>
      </template>
    </VirtualList>
  </UiPage>
</template>
