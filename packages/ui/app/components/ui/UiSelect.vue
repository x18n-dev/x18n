<script setup lang="ts" generic="T extends string | undefined">
defineOptions({ inheritAttrs: false })

const model = defineModel<T>({ required: true })
</script>

<template>
  <span class="relative inline-flex items-center">
    <select v-model="model" v-bind="$attrs" class="input appearance-none pe-6">
      <slot />
    </select>
    <span class="i-ph-caret-down pointer-events-none absolute end-1 text-xs color-muted" aria-hidden="true" />
  </span>
</template>
