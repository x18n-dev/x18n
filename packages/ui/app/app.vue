<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { NuxtLink, NuxtPage } from '#components'
import { useHead, useRoute, useRouter } from '#imports'
import { pendingAuth, useBackend } from './backend'
import LanguageMenu from './components/LanguageMenu.vue'
import LocaleBar from './components/LocaleBar.vue'
import LogoMark from './components/LogoMark.vue'
import UiSelect from './components/ui/UiSelect.vue'
import { setupI18n, t } from './i18n'
import { backend, currentProject, projectList, projectName, recentKeys, revision } from './state'
import { setupTheme } from './theme'

const nav = computed<{ to: string, label: string, count?: number }[]>(() => [
  {
    to: '/',
    label: t('nav.overview'),
  },
  {
    to: '/diagnostics',
    label: t('nav.diagnostics'),
    count: currentProject.value
      ? currentProject.value.diagnostics.errors + currentProject.value.diagnostics.warnings
      : 0,
  },
  {
    to: '/keys',
    label: t('nav.keys'),
  },
  {
    to: '/usages',
    label: t('nav.usages'),
  },
  ...currentProject.value?.reviews === undefined
    ? []
    : [
        {
          to: '/reviews',
          label: t('nav.reviews'),
          count: currentProject.value.reviews,
        },
      ],
  {
    to: '/extract',
    label: t('nav.extract'),
  },
  {
    to: '/project',
    label: t('nav.project'),
  },
])

// `Keys · my-app · x18n`: the page, then the project when there is a choice of projects.
const route = useRoute()
const router = useRouter()
useHead({
  title: computed(() => {
    const page = nav.value.filter(item => item.to === '/'
      ? route.path === '/'
      : route.path.startsWith(item.to)).at(-1)?.label
    const project = (projectList.value?.projects.length ?? 0) > 1
      ? projectName.value
      : undefined
    return [
      page,
      project,
      t('app.name'),
    ].filter(Boolean).join(' · ')
  }),
})

const bar = useTemplateRef<HTMLElement>('bar')
const navArea = useTemplateRef<HTMLElement>('navArea')
const desktopNav = useTemplateRef<HTMLElement>('desktopNav')
const desktopNavFits = ref(true)
let navObserver: ResizeObserver | undefined

function measureNav(): void {
  const area = navArea.value
  const navEl = desktopNav.value
  if (!area || !navEl)
    return
  desktopNavFits.value = area.clientWidth >= navEl.scrollWidth
}

onMounted(() => {
  measureNav()
  navObserver = new ResizeObserver(measureNav)
  for (const el of [bar.value, navArea.value, desktopNav.value]) {
    if (el)
      navObserver.observe(el)
  }
})

onBeforeUnmount(() => navObserver?.disconnect())

function isActive(to: string): boolean {
  return to === '/'
    ? route.path === '/'
    : route.path === to || route.path.startsWith(`${to}/`)
}

const mobileNav = computed({
  get: () => nav.value.find(item => isActive(item.to))?.to ?? '/',
  set: (to: string) => {
    void router.push(to)
  },
})

const error = ref<string>()
const code = ref('')
const codeRejected = ref(false)

async function submitCode(): Promise<void> {
  codeRejected.value = !(await pendingAuth.value?.(code.value.trim()))
}

async function refreshProjects(): Promise<void> {
  const list = await backend.value!.project()
  projectList.value = list
  if (!list.projects.some(p => p.name === projectName.value))
    projectName.value = list.projects[0]?.name
}

setupTheme()
setupI18n()
onMounted(async () => {
  try {
    const b = await useBackend()
    backend.value = b
    await refreshProjects()
    b.onChange((state) => {
      recentKeys.value = state.changedKeys
      revision.value++
      void refreshProjects()
    })
  }
  catch (e) {
    error.value = e instanceof Error
      ? e.message
      : String(e)
  }
})
</script>

<template>
  <div class="h-full flex flex-col bg-base color-base font-sans text-sm">
    <header class="shrink-0 border-b border-strong">
      <div ref="bar" class="h-12 flex items-center gap-3 border-b border-base px-4 lg:gap-6">
        <NuxtLink to="/" class="ui-focus flex shrink-0 items-center gap-2.5 font-mono text-sm font-medium">
          <LogoMark class="size-6 shrink-0" />
          <span class="max-sm:hidden">{{ t('app.name') }}</span>
        </NuxtLink>
        <div ref="navArea" class="relative min-w-0 flex-auto">
          <UiSelect v-if="!desktopNavFits" v-model="mobileNav" class="max-w-28 truncate font-mono text-xs" :aria-label="t('app.name')">
            <option v-for="item in nav" :key="item.to" :value="item.to">
              {{ item.label }}{{ item.count ? ` (${item.count})` : '' }}
            </option>
          </UiSelect>
          <nav ref="desktopNav" class="items-center gap-1" :class="desktopNavFits ? 'flex shrink-0' : 'invisible pointer-events-none absolute start-0 top-0 flex'">
            <NuxtLink
              v-for="item in nav"
              :key="item.to"
              :to="item.to"
              class="ui-focus whitespace-nowrap px-2 py-1 font-mono text-xs uppercase tracking-[0.12em] color-muted transition-colors hover:color-base"
              :class="isActive(item.to) && '!color-base'"
            >
              {{ item.label }}
              <span v-if="item.count" class="ms-0.5 tabular-nums color-warn">{{ item.count }}</span>
            </NuxtLink>
          </nav>
        </div>
        <span v-if="backend?.mode === 'static'" class="badge" :title="t('app.staticHint')">{{ t('app.static') }}</span>
        <label v-if="(projectList?.projects.length ?? 0) > 1" class="flex min-w-0 items-center gap-2">
          <span class="label max-md:hidden">{{ t('app.project') }}</span>
          <UiSelect v-model="projectName" class="max-w-28 truncate font-mono text-xs">
            <option v-for="p in projectList?.projects" :key="p.name" :value="p.name">
              {{ p.name }}
            </option>
          </UiSelect>
        </label>
        <LanguageMenu class="shrink-0" />
      </div>
      <LocaleBar v-if="projectName && !pendingAuth" />
    </header>

    <main class="flex-auto min-h-0 of-auto" style="overflow-x: clip">
      <form v-if="pendingAuth" class="max-w-sm mx-auto mt-20 flex flex-col gap-4" @submit.prevent="submitCode">
        <span class="label">{{ t('auth.label') }}</span>
        <h1 class="text-2xl font-semibold tracking-tight">
          {{ t('auth.title') }}
        </h1>
        <p class="color-muted">
          {{ t('auth.hint') }}
        </p>
        <input v-model="code" class="input h-11 font-mono text-lg tracking-[0.4em]" inputmode="numeric" autocomplete="one-time-code" :aria-label="t('auth.code')" autofocus>
        <p v-if="codeRejected" class="color-error">
          {{ t('auth.rejected') }}
        </p>
        <button class="btn-solid self-start" type="submit">
          {{ t('auth.submit') }}
        </button>
      </form>
      <p v-else-if="error" class="p-4 color-error">
        {{ t('app.error', { message: error }) }}
      </p>
      <p v-else-if="!projectName" class="p-4 label">
        {{ t('app.loading') }}
      </p>
      <NuxtPage v-else />
    </main>
  </div>
</template>
