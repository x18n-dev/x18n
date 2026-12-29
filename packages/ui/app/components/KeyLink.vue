<script setup lang="ts">
import type { KeyString } from '@x18n/core'
import { NuxtLink } from '#components'
import { keyRoute } from '../links'

const { keyName, file } = defineProps<{
  keyName: KeyString
  file?: string | undefined
}>()
</script>

<template>
  <NuxtLink :to="keyRoute(keyName, file)" class="ui-focus inline-block max-w-full truncate border border-base px-1.5 font-mono text-xs hover:border-inverse">
    {{ keyName }}
  </NuxtLink>
</template>
