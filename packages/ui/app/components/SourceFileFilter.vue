<script setup lang="ts">
import type { KeyTable } from '../../src/node/types'
import { onClickOutside, useVirtualList } from '@vueuse/core'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { t } from '../i18n'
import { isComposing } from '../keyboard'

const { files } = defineProps<{ files: NonNullable<KeyTable['sourceFiles']> }>()
const selected = defineModel<string>({ required: true })
const open = ref(false)
const query = ref('')
const root = useTemplateRef<HTMLElement>('root')
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const search = useTemplateRef<HTMLInputElement>('search')
const matches = computed(() => {
  const term = query.value.trim().toLowerCase()
  return term
    ? files.filter(file => file.path.toLowerCase().includes(term))
    : files
})

const { list, containerProps, wrapperProps, scrollTo } = useVirtualList(matches, { itemHeight: 28, overscan: 5 })
watch(query, () => scrollTo(0))

function onFocusOut(event: FocusEvent): void {
  // Clicking a button in Safari can blur the input without focusing the button.
  if (event.relatedTarget instanceof Node && !root.value?.contains(event.relatedTarget))
    open.value = false
}

onClickOutside(root, () => open.value = false)

async function toggle(): Promise<void> {
  open.value = !open.value
  if (open.value) {
    query.value = ''
    await nextTick()
    search.value?.focus()
  }
}

function close(): void {
  open.value = false
  trigger.value?.focus()
}

function select(path: string): void {
  selected.value = path
  close()
}
</script>

<template>
  <div ref="root" class="relative flex items-center" @keydown.escape="!isComposing($event) && close()" @focusout="onFocusOut">
    <button ref="trigger" type="button" class="input ui-focus max-w-60 flex items-center gap-2 text-xs" :aria-expanded="open" :title="selected || undefined" @click="toggle">
      <span class="i-ph-file-code-duotone shrink-0" />
      <span class="truncate" :dir="selected ? 'ltr' : undefined">{{ selected || t('keys.sourceFile') }}</span>
    </button>
    <button v-if="selected" type="button" class="btn-icon" :aria-label="t('keys.clearFile')" :title="t('keys.clearFile')" @click="select('')">
      <span class="i-ph-x" />
    </button>
    <div v-if="open" class="absolute start-0 top-full z-30 mt-1 w-72 max-w-80vw border border-strong bg-base p-1 shadow-lg">
      <input ref="search" v-model="query" class="input w-full text-xs" :placeholder="t('keys.searchFiles')" :aria-label="t('keys.searchFiles')">
      <div v-if="matches.length" v-bind="containerProps" class="max-h-60">
        <div v-bind="wrapperProps">
          <button v-for="{ data: file } in list" :key="file.path" type="button" dir="ltr" class="ui-focus-inset block h-7 w-full truncate px-2 text-left font-mono text-xs hover:bg-hover" :title="file.path" :aria-pressed="file.path === selected" @click="select(file.path)">
            {{ file.path }}
          </button>
        </div>
      </div>
      <p v-else class="p-2 text-xs color-muted">
        {{ t('keys.noFiles') }}
      </p>
    </div>
  </div>
</template>
