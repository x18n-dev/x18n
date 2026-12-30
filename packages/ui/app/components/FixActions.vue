<script setup lang="ts">
import type { Fix } from '@x18n/core'
import type { UiEditOp } from '../../src/node/types'
import { computed } from 'vue'
import { applyEdit } from '../edit'
import InfoPop from './InfoPop.vue'

const { fixes } = defineProps<{
  fixes: readonly Fix[]
}>()

function isUiOp(op: Fix['ops'][number]): op is UiEditOp {
  return op.type !== 'extract' && op.type !== 'format'
}

function fixIcon(fix: Fix): string {
  const first = fix.ops[0]
  if (first?.type === 'delete')
    return 'i-ph-trash-duotone'
  if (first?.type === 'set') {
    return first.value === ''
      ? 'i-ph-plus-duotone'
      : 'i-ph-copy-duotone'
  }
  return 'i-ph-wrench-duotone'
}

const usable = computed(() => fixes.filter(fix => fix.ops.length > 0 && fix.ops.every(isUiOp)))
</script>

<template>
  <div v-if="usable.length" class="flex flex-wrap justify-end gap-1">
    <InfoPop
      v-for="(fix, i) in usable"
      :key="`${fix.title}-${i}`"
      :icon="fixIcon(fix)"
      :label="fix.title"
      :pinnable="false"
      @click="applyEdit(fix.ops.filter(isUiOp))"
    >
      <span class="text-xs">{{ fix.title }}</span>
    </InfoPop>
  </div>
</template>
