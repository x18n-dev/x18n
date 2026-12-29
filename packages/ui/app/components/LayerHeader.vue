<script setup lang="ts">
import { t } from '../i18n'

defineProps<{
  file?: string | undefined
  count: number
  open: boolean
  sticky?: boolean
}>()

const emit = defineEmits<{
  toggle: []
}>()
</script>

<template>
  <button
    type="button"
    class="ui-focus-inset flex h-8 w-full items-center gap-2 border-b border-base bg-base px-4 text-start transition-colors"
    :class="sticky ? undefined : 'hover:bg-hover'"
    :aria-expanded="open"
    @click="emit('toggle')"
  >
    <span class="i-ph-caret-right-duotone shrink-0 color-muted transition-transform" :class="open ? 'rotate-90' : 'rtl:rotate-180'" />
    <span v-if="file" class="i-ph-file-text-duotone shrink-0 color-faint" />
    <span v-if="file" class="min-w-0 truncate font-mono text-[11px] color-muted" :title="file">{{ file }}</span>
    <span v-else class="label">{{ t('detail.sharedLayer') }}</span>
    <span class="shrink-0 font-mono text-[10px] color-faint tabular-nums">{{ count }}</span>
  </button>
</template>
