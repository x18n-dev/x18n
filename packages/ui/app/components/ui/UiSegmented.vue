<script setup lang="ts" generic="T extends string">
defineProps<{
  options: readonly { value: T, label: string }[]
  /** Accessible name of the group. */
  label: string
}>()
const model = defineModel<T>({ required: true })
</script>

<template>
  <div role="tablist" :aria-label="label" class="inline-flex w-fit border border-strong">
    <template v-for="(option, i) in options" :key="option.value">
      <span v-if="i > 0" class="w-px shrink-0 bg-[var(--x-line-strong)]" aria-hidden="true" />
      <button
        type="button"
        role="tab"
        :aria-selected="model === option.value"
        class="ui-focus h-8 px-3 text-xs font-medium transition-colors"
        :class="model === option.value ? 'bg-inverse color-inverse' : 'color-muted hover:color-base hover:bg-hover'"
        @click="model = option.value"
      >
        {{ option.label }}
      </button>
    </template>
  </div>
</template>
