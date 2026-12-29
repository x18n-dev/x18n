<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue'

const { text, align = 'left', always = false, delay = 300, placement: preferred = 'auto', interactive = false } = defineProps<{
  text?: string
  align?: 'left' | 'right'
  /** Show even when the trigger is not truncated. */
  always?: boolean
  /** Hover delay in ms. */
  delay?: number | undefined
  /** Preferred side; auto prefers top and falls back to bottom. */
  placement?: 'auto' | 'top' | 'bottom' | undefined
  /** Keep the panel open while hovering it (for scrolling long content). */
  interactive?: boolean
}>()

const root = useTemplateRef<HTMLElement>('root')
const tooltip = useTemplateRef<HTMLElement>('tooltip')
const open = ref(false)
let anchor: DOMRect | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let leaveTimer: ReturnType<typeof setTimeout> | undefined

function schedule(): void {
  clearTimeout(timer)
  timer = setTimeout(show, delay)
}

function hide(): void {
  clearTimeout(timer)
  clearTimeout(leaveTimer)
  timer = undefined
  leaveTimer = undefined
  open.value = false
}

function leave(): void {
  clearTimeout(timer)
  timer = undefined
  if (!interactive) {
    hide()
    return
  }
  clearTimeout(leaveTimer)
  leaveTimer = setTimeout(hide, 150)
}

function enterPanel(): void {
  if (!interactive)
    return
  clearTimeout(timer)
  clearTimeout(leaveTimer)
  timer = undefined
  leaveTimer = undefined
}

function leavePanel(): void {
  if (interactive)
    hide()
}

onBeforeUnmount(() => {
  clearTimeout(timer)
  clearTimeout(leaveTimer)
})
const at = ref({ left: 0, top: 0 })

function show(): void {
  const trigger = root.value?.firstElementChild
  if (!(trigger instanceof HTMLElement))
    return
  if (!always && trigger.scrollWidth <= trigger.clientWidth && trigger.scrollHeight <= trigger.clientHeight)
    return
  const rect = trigger.getBoundingClientRect()
  anchor = rect
  at.value = {
    left: align === 'right'
      ? rect.right
      : rect.left,
    top: rect.bottom + 4,
  }
  open.value = true
  void nextTick(place)
}

function place(): void {
  if (!anchor)
    return
  const width = tooltip.value?.offsetWidth ?? 0
  const height = tooltip.value?.offsetHeight ?? 0
  const margin = 8
  const gap = 4
  const vw = window.innerWidth
  const vh = window.innerHeight
  const raw = align === 'right'
    ? anchor.right - width
    : anchor.left
  const left = Math.min(Math.max(margin, raw), Math.max(margin, vw - width - margin))
  const above = anchor.top - gap - height
  const below = anchor.bottom + gap
  let top: number
  if (preferred === 'bottom') {
    top = below
  }
  else if (preferred === 'top') {
    top = above
  }
  else {
    const aboveSpace = anchor.top - gap - margin
    const belowSpace = vh - margin - anchor.bottom - gap
    top = aboveSpace >= height || aboveSpace >= belowSpace
      ? above
      : below
  }
  top = Math.min(Math.max(margin, top), Math.max(margin, vh - margin - height))
  at.value = { left, top }
}

const style = computed(() => ({
  left: `${at.value.left}px`,
  top: `${at.value.top}px`,
  maxWidth: 'min(24rem, calc(100vw - 16px))',
  maxHeight: 'calc(100vh - 16px)',
  overflow: 'auto',
}))
</script>

<template>
  <span ref="root" class="relative inline-flex min-w-0" @mouseenter="schedule" @mouseleave="leave" @focusin="show" @focusout="hide">
    <slot />
    <Teleport to="body">
      <div v-if="open" ref="tooltip" role="tooltip" class="fixed z-50 grid w-max max-w-96 gap-1 border border-strong bg-base p-2 text-xs shadow-lg" :class="interactive ? 'pointer-events-auto' : 'pointer-events-none'" :style="style" @mouseenter="enterPanel" @mouseleave="leavePanel">
        <slot name="content">
          <span class="whitespace-pre-wrap break-words">{{ text }}</span>
        </slot>
      </div>
    </Teleport>
  </span>
</template>
