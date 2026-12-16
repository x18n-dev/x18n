import type { NavigationMenuItem } from '@nuxt/ui/components/NavigationMenu.vue'
import type { NavigationItem } from 'comark-content'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { DocsLocale } from '../utils/locales'
import type { PageGroup } from '../../preset-groups'
import { docsLocales, localizePath } from '../utils/locales'

export interface NavGroup {
  label: string
  /** Top-level content sections grouped under this tab. */
  sections?: string[]
  /** Where the tab links: the first leaf page of the first section (default) or the section index page. */
  link?: 'first-leaf' | 'section'
  /** Explicit target for a tab backed by an app route rather than content sections. */
  to?: string
  /** Path prefix that marks a manual tab active; defaults to `to`. */
  activePath?: string
  /** Dropdown items for a manual tab. */
  children?: NavGroupChild[]
  /** For a single-section tab: the sidebar shows these collapsible groups of its pages, the one with the current page open. */
  groups?: PageGroup[]
  /** With `groups`: pages that stay plain links above the groups, in this order. */
  ungrouped?: string[]
}

export interface NavGroupChild {
  label: string
  to: string
  /** Path prefix that marks the child active; defaults to `to` without its query string. */
  activePath?: string
}

function firstLeaf(item: NavigationItem): string {
  let current = item
  while (current.children?.length) current = current.children[0]!
  return current.path
}

/** Logical top-level segment of a path, ignoring the active version `base`. */
function segmentOf(path: string, base: string): string {
  const rel = base && path.startsWith(base)
    ? path.slice(base.length)
    : path
  return rel.split('/').filter(Boolean)[0] ?? ''
}

function childIsActive(target: string, route: RouteLocationNormalizedLoaded): boolean {
  const [path, search] = target.split('?')
  if (!route.path.startsWith(path!))
    return false

  for (const [key, value] of new URLSearchParams(search ?? '')) {
    const current = route.query[key]
    const currentValue = Array.isArray(current)
      ? current[0]
      : current
    if (currentValue !== value)
      return false
  }
  return true
}

// Shadows the comark-docs layer's composable: a tab with `sections` may also
// carry `children`, so it shows a dropdown and still drives the sidebar, each
// locale gets its own tabs and sidebar (see `utils/locales.ts`), and there is
// no GitHub tab (the header has a GitHub button).

/** The `header.nav` groups from app.config; defaults to one tab per top-level navigation node. */
function navGroups(navigation: NavigationItem[], base: string): NavGroup[] {
  const { header } = useAppConfig()
  const groups = (header?.nav ?? []) as NavGroup[]
  if (groups.length)
    return groups

  return navigation.map(item => ({
    label: item.title,
    sections: [
      segmentOf(item.path, base),
    ],
  }))
}

/**
 * The navigation of the active locale: the children of its `/<slug>` node, or, for English, the tree
 * without the translated locales.
 */
function localeNavigation(navigation: NavigationItem[], routeBase: string, locale: DocsLocale): NavigationItem[] {
  if (locale.slug)
    return navigation.find(item => item.path === `${routeBase}/${locale.slug}`)?.children ?? []
  const translated = new Set(docsLocales.filter(l => l.slug).map(l => `${routeBase}/${l.slug}`))
  return navigation.filter(item => !translated.has(item.path))
}

/** An internal link of a manual tab, in the active locale. */
function localeLink(to: string, locale: DocsLocale): string {
  return to.startsWith('http')
    ? to
    : localizePath(to, locale)
}

/** High-level navbar items, one per configured nav group. The GitHub link and the locale select are header buttons. */
export function useMainNavigation(): ComputedRef<NavigationMenuItem[]> {
  const route = useRoute()
  const content = useDocsContent()
  const active = useDocsLocale()
  const navigation = inject<Ref<NavigationItem[]>>('navigation', ref([]))

  return computed<NavigationMenuItem[]>(() => {
    const { locale, base } = active.value
    const label = (text: string): string => locale.labels?.[text] ?? text
    const nav = localeNavigation(navigation.value ?? [], content.value.routeBase, locale)
    const seg = segmentOf(route.path, base)

    const bySegment = new Map<string, NavigationItem>()
    for (const item of nav) bySegment.set(segmentOf(item.path, base), item)

    const items: NavigationMenuItem[] = []

    for (const group of navGroups(nav, base)) {
      // Manual tab: an explicit app-route link, optionally with a dropdown.
      const node = group.sections?.map(s => bySegment.get(s)).find(Boolean)
      if (!group.to && !node)
        continue
      const to = group.to
        ? localeLink(group.to, locale)
        : group.link === 'section'
          ? node!.path
          : firstLeaf(node!)
      items.push({
        label: label(group.label),
        to,
        active: group.sections?.length
          ? group.sections.includes(seg)
          : seg === segmentOf(localeLink(group.activePath ?? group.to!, locale), base),
        ...(group.children?.length && {
          children: group.children.map((child) => {
            const childTo = localeLink(child.to, locale)
            return {
              label: label(child.label),
              to: childTo,
              target: child.to.startsWith('http')
                ? '_blank'
                : undefined,
              active: !child.to.startsWith('http') && childIsActive(child.activePath
                ? localeLink(child.activePath, locale)
                : childTo, route),
            }
          }),
        }),
      })
    }

    return items
  })
}

const lastSegment = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? ''

/**
 * The pages of a section in `groups`, in the order the groups name them. The `ungrouped` pages, such as `general`,
 * stay plain links above the groups. The group of the current page (matched by its last segment, so a trailing
 * slash does not matter) gets `current: true` and is the one open.
 */
function groupPages(section: NavigationItem, pages: NavigationItem[], groups: PageGroup[], ungrouped: string[], current: string): NavigationItem[] {
  const bySegment = new Map(pages.map(page => [
    lastSegment(page.path),
    page,
  ]))
  const named = new Set(groups.flatMap(group => group.pages))
  const currentGroup = bySegment.has(lastSegment(current))
    ? groups.find(group => group.pages.includes(lastSegment(current)))
    : undefined
  // The listed plain links first, then any page no list names, so a new page still shows (the docs check flags it).
  const listed = ungrouped.flatMap((segment) => {
    const page = bySegment.get(segment)
    return page
      ? [page]
      : []
  })
  const tree: NavigationItem[] = [
    ...listed,
    ...pages.filter(page => !named.has(lastSegment(page.path)) && !ungrouped.includes(lastSegment(page.path))),
  ]
  for (const group of groups) {
    const children = group.pages.flatMap((segment) => {
      const page = bySegment.get(segment)
      return page
        ? [page]
        : []
    })
    if (!children.length)
      continue
    tree.push({
      title: group.label,
      path: `${section.path}#${group.label}`,
      icon: group.icon,
      current: group === currentGroup,
      // Opens only the current page's group; Nuxt UI would match the route exactly, missing `/presets/vue-i18n/`.
      defaultOpen: group === currentGroup,
      // The layer makes sidebar icons grayscale. Every logo shows its colors until a page of a group is open; then only that group's does.
      ...((!currentGroup || group === currentGroup) && {
        ui: {
          linkLeadingIcon: ['grayscale-0', group.iconClass].filter(Boolean).join(' '),
        },
      }),
      children,
    })
  }
  return tree
}

/** The active tab's config, from the current route. */
function activeGroup(navigation: NavigationItem[], base: string, path: string): NavGroup | undefined {
  const groups = navGroups(navigation, base)
  const seg = segmentOf(path, base)
  return groups.find(group => group.sections?.includes(seg)) ?? groups[0]
}

/** The sidebar tree for the active tab. */
export function useFilteredNavigation(): ComputedRef<NavigationItem[]> {
  const route = useRoute()
  const content = useDocsContent()
  const active = useDocsLocale()
  const navigation = inject<Ref<NavigationItem[]>>('navigation', ref([]))

  return computed<NavigationItem[]>(() => {
    const { locale, base } = active.value
    const nav = localeNavigation(navigation.value ?? [], content.value.routeBase, locale)

    const group = activeGroup(nav, base, route.path)
    const sections = group?.sections
    // Manual tabs (no sections) have no content sidebar; fall back to the full tree.
    if (!sections?.length)
      return nav

    // Single-section tab: that section's children as a flat tree, or in its page groups.
    if (sections.length === 1) {
      const node = nav.find(item => segmentOf(item.path, base) === sections[0])
      const pages = (node?.children ?? []).filter(child => child.path !== node?.path)
      return node && group.groups?.length
        ? groupPages(node, pages, group.groups, group.ungrouped ?? [], route.path)
        : pages
    }

    // Multi-section tab: the sections as collapsible groups.
    return nav.filter(item => sections.includes(segmentOf(item.path, base)))
  })
}
