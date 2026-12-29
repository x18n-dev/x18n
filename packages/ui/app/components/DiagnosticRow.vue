<script setup lang="ts">
import type { WireDiagnostic } from '@x18n/core'
import FilePath from './FilePath.vue'
import KeyLink from './KeyLink.vue'
import LocaleFlag from './LocaleFlag.vue'

defineProps<{
  diagnostic: WireDiagnostic
}>()
</script>

<template>
  <div class="grid gap-1 border-b border-base px-4 py-3">
    <div class="flex items-center gap-2">
      <span :class="diagnostic.severity === 'error' ? 'i-ph-x-circle-duotone color-error' : 'i-ph-warning-duotone color-warn'" />
      <span class="font-mono text-xs color-muted">{{ diagnostic.code }}</span>
      <span class="flex-auto" />
      <slot name="actions" />
      <span v-if="diagnostic.locale" class="inline-flex items-center gap-1.5 font-mono text-xs">
        <LocaleFlag :code="diagnostic.locale" />{{ diagnostic.locale }}
      </span>
    </div>
    <p class="ps-6">
      {{ diagnostic.message }}
    </p>
    <div v-if="diagnostic.key || diagnostic.file" class="flex flex-wrap items-center gap-x-4 gap-y-1 ps-6">
      <KeyLink v-if="diagnostic.key" :key-name="diagnostic.key" :file="diagnostic.file" />
      <FilePath v-if="diagnostic.file" :path="diagnostic.file" :line="diagnostic.range?.line" :column="diagnostic.range?.column" />
    </div>
  </div>
</template>
