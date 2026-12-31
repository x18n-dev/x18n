/**
 * Vuetify 3 props that the component passes through its locale `t()` function. A static string on one of these
 * props is a translate key. Components are keyed by normalized tag name (`VDataTable` and `v-data-table` both become
 * `vdatatable`); props are camelCase.
 */
const vuetifyKeyAttributes: Readonly<Record<string, readonly string[]>> = {
  valert: ['closeLabel'],
  vautocomplete: ['noDataText'],
  vbadge: ['label'],
  vcalendar: ['eventMoreText'],
  vchip: ['closeLabel'],
  vcombobox: ['noDataText'],
  vconfirmedit: ['cancelText', 'okText'],
  vdatatable: [
    'itemsPerPageText',
    'loadingText',
    'noDataText',
    'pageText',
    'selectAllLabel',
  ],
  vdatatablefooter: ['itemsPerPageText', 'pageText'],
  vdatatableheaders: ['selectAllLabel'],
  vdatatablerow: ['selectRowLabel'],
  vdatatablerows: ['loadingText', 'noDataText'],
  vdatatableserver: [
    'itemsPerPageText',
    'loadingText',
    'noDataText',
    'pageText',
    'selectAllLabel',
  ],
  vdatatablevirtual: ['loadingText', 'noDataText', 'selectAllLabel'],
  vdatepicker: ['header', 'title'],
  vfileinput: ['counterSizeString', 'counterString'],
  vinfinitescroll: ['emptyText', 'loadMoreText'],
  votpinput: ['label'],
  vpagination: [
    'ariaLabel',
    'currentPageAriaLabel',
    'firstAriaLabel',
    'lastAriaLabel',
    'nextAriaLabel',
    'pageAriaLabel',
    'previousAriaLabel',
  ],
  vrating: ['itemAriaLabel'],
  vselect: ['noDataText'],
  vskeletonloader: ['loadingText'],
  vsnackbarqueue: ['closeText'],
  vstepper: ['nextText', 'prevText'],
  vstepperactions: ['nextText', 'prevText'],
  vtimepicker: ['title'],
  vtreeview: ['noDataText'],
}

function camelCase(name: string): string {
  return name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

/** Whether a static attribute on a Vue element is one of Vuetify's translated props. */
export function isVuetifyKeyAttribute(tag: string, name: string): boolean {
  const props = vuetifyKeyAttributes[tag.replaceAll('-', '').toLowerCase()]
  return props?.includes(camelCase(name)) ?? false
}
