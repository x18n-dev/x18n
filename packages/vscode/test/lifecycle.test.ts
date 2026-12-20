import type { DecorationsResult, OpenUiResult, ReviewsResult } from '@x18n/lsp'
import type { X18nClient } from '../src/model/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

function deferred<T = void>(): { promise: Promise<T>, resolve: (value: T) => void, reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createRefreshEmitter(): { fire: () => void, event: (cb: () => void) => { dispose: () => void } } {
  let listener: (() => void) | undefined
  return {
    fire: () => listener?.(),
    event: (cb) => {
      listener = cb
      return {
        dispose: () => {},
      }
    },
  }
}

describe('vscode async lifecycle guards', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('useUiPanel ignores stale open() responses and does not create a panel after dispose', async () => {
    const disposables: { dispose: () => void }[] = []
    const panels: { title: string, webview: { html: string, postMessage: () => Promise<boolean> }, reveal: () => void, dispose: () => void, onDidDispose: (cb: () => void) => void }[] = []
    const extGates = [
      deferred<string>(),
      deferred<string>(),
    ]
    let extIdx = 0

    vi.doMock('reactive-vscode', () => ({
      useDisposable: <T extends { dispose: () => void }>(d: T): T => {
        disposables.push(d)
        return d
      },
    }))
    vi.doMock('vscode', () => ({
      ViewColumn: { Active: 1 },
      Uri: {
        parse: (s: string) => ({
          toString: () => s,
        }),
      },
      env: {
        language: 'en',
        asExternalUri: async () => {
          const url = await extGates[extIdx++]!.promise
          return {
            toString: () => url,
          }
        },
      },
      window: {
        activeColorTheme: { kind: 2 },
        onDidChangeActiveColorTheme: () => ({
          dispose: () => {},
        }),
        createWebviewPanel: (_id: string, title: string) => {
          const panel = {
            title,
            webview: {
              html: '',
              postMessage: async () => true,
            },
            reveal: () => {},
            dispose: () => {},
            onDidDispose: () => {},
          }
          panels.push(panel)
          return panel
        },
      },
    }))

    const { useUiPanel } = await import('../src/panel')
    const openGates = [
      deferred<OpenUiResult>(),
      deferred<OpenUiResult>(),
    ]
    let openIdx = 0
    const x18n: X18nClient = {
      request: () => openGates[openIdx++]!.promise as never,
    }

    const ui = useUiPanel(x18n)
    const p1 = ui.open({ key: 'first' })
    const p2 = ui.open({ key: 'second' })

    // Second request finishes first, first finishes second -> panel must keep `second`.
    openGates[1]!.resolve({ url: 'http://127.0.0.1:4000/', token: 't2' })
    extGates[0]!.resolve('http://127.0.0.1:4000/')
    await p2
    expect(panels).toHaveLength(1)
    expect(panels[0]!.title).toBe('x18n: second')

    openGates[0]!.resolve({ url: 'http://127.0.0.1:4000/', token: 't1' })
    await p1
    expect(panels[0]!.title).toBe('x18n: second')

    // Dispose while a new open() is in flight -> no new panel is created.
    const panelsBefore = panels.length
    panels.length = 0
    expect(panelsBefore).toBe(1)

    const ui2 = useUiPanel({
      request: () => openGates[0]!.promise as never,
    })
    const open3 = deferred<OpenUiResult>()
    const ui3 = useUiPanel({
      request: () => open3.promise as never,
    })
    void ui2
    const p3 = ui3.open({ key: 'after-dispose' })
    disposables.forEach(d => d.dispose())
    open3.resolve({ url: 'http://127.0.0.1:4000/', token: 't3' })
    await p3
    expect(panels).toHaveLength(0)
  })

  it('useReviews ignores an older reload that settles after a newer reload', async () => {
    const refresh = createRefreshEmitter()
    const created: { label: string, disposed: boolean, dispose: () => void, state?: number, collapsibleState?: number }[] = []

    vi.doMock('reactive-vscode', () => ({
      useDisposable: <T>(d: T): T => d,
      useCommand: () => {},
    }))
    vi.doMock('vscode', () => ({
      CommentMode: { Preview: 1 },
      CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 },
      CommentThreadState: { Unresolved: 0, Resolved: 1 },
      MarkdownString: class { constructor(public value: string) {} },
      Range: class { constructor(public sl: number, public sc: number, public el: number, public ec: number) {} },
      Uri: {
        parse: (s: string) => ({
          toString: () => s,
        }),
      },
      window: {
        showErrorMessage: () => {},
        showWarningMessage: () => {},
      },
      comments: {
        createCommentController: () => ({
          dispose: () => {},
          createCommentThread: () => {
            const t = {
              label: '',
              disposed: false,
              dispose() {
                this.disposed = true
              },
            }
            created.push(t)
            return t
          },
        }),
      },
    }))

    const { useReviews } = await import('../src/reviews')
    const gates = [
      deferred<ReviewsResult>(),
      deferred<ReviewsResult>(),
    ]
    let idx = 0
    const x18n: X18nClient = {
      request: () => gates[idx++]!.promise as never,
    }
    useReviews(x18n, async () => {}, refresh.event as never)

    refresh.fire()
    refresh.fire()

    const thread = (locale: string): ReviewsResult => ({
      threads: [
        {
          project: 'app',
          key: 'a',
          locale,
          state: 'commented',
          location: {
            uri: 'file:///a.json',
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 1 },
            },
          },
          comments: [
            {
              id: locale,
              type: 'comment',
              time: '2026-01-01T00:00:00Z',
              text: locale,
              stale: false,
            },
          ],
        },
      ],
    })

    // Second reload settles first with `de`; first settles second with stale `fr`.
    gates[1]!.resolve(thread('de'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(created.filter(t => !t.disposed).map(t => t.label)).toEqual([
      expect.stringContaining('de'),
    ])

    gates[0]!.resolve(thread('fr'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(created.filter(t => !t.disposed).map(t => t.label)).toEqual([
      expect.stringContaining('de'),
    ])
  })

  it('useAnnotations drops stale responses and does not resurrect closed documents', async () => {
    const refresh = createRefreshEmitter()
    let fireClose: ((doc: { uri: { toString: () => string } }) => void) | undefined
    let fireChange: ((e: { document: { uri: { toString: () => string } } }) => void) | undefined

    const docUri = 'file:///src/app.ts'
    const fakeEditor = {
      document: {
        uri: {
          toString: () => docUri,
        },
      },
      selections: [],
      setDecorations: () => {},
    }

    vi.doMock('reactive-vscode', () => ({
      useDisposable: <T>(d: T): T => d,
      watch: () => {},
    }))
    vi.doMock('../src/config', () => ({
      annotationInPlace: () => true,
      config: {
        annotations: true,
        annotationInPlaceFullMatch: '',
        annotationMaxLength: 40,
        theme: {
          annotation: '',
          annotationMissing: '',
          annotationBorder: '',
          annotationMissingBorder: '',
          annotationInPlaceFullMatch: '',
        },
      },
    }))
    vi.doMock('vscode', () => ({
      Range: class { constructor(public sl: number, public sc: number, public el: number, public ec: number) {} },
      ThemeColor: class { constructor(public id: string) {} },
      window: {
        visibleTextEditors: [fakeEditor],
        createTextEditorDecorationType: () => ({
          dispose: () => {},
        }),
        onDidChangeVisibleTextEditors: () => ({
          dispose: () => {},
        }),
        onDidChangeTextEditorSelection: () => ({
          dispose: () => {},
        }),
      },
      workspace: {
        onDidChangeTextDocument: (cb: typeof fireChange) => {
          fireChange = cb
          return {
            dispose: () => {},
          }
        },
        onDidCloseTextDocument: (cb: typeof fireClose) => {
          fireClose = cb
          return {
            dispose: () => {},
          }
        },
      },
    }))

    const { useAnnotations } = await import('../src/annotations')
    const gates = [
      deferred<DecorationsResult>(),
      deferred<DecorationsResult>(),
    ]
    let idx = 0
    const x18n: X18nClient = {
      request: () => gates[idx++]!.promise as never,
    }
    const annotations = useAnnotations(x18n, refresh.event as never)

    const deco = (text: string): DecorationsResult => ({
      locale: 'en',
      decorations: [
        {
          key: 'a',
          value: text,
          state: 'ok',
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 5 },
          },
        },
      ],
    })

    // Trigger two overlapping loads via refresh; newer resolves first, older must not overwrite it.
    refresh.fire()
    refresh.fire()
    gates[1]!.resolve(deco('fresh'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(annotations.inPlace(docUri).replaced.map(r => r.text)).toEqual(['fresh'])

    gates[0]!.resolve(deco('stale'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(annotations.inPlace(docUri).replaced.map(r => r.text)).toEqual(['fresh'])

    // Edit schedules 300ms timer, then close cancels it and clears state.
    fireChange!({
      document: {
        uri: {
          toString: () => docUri,
        },
      },
    })
    fireClose!({
      uri: {
        toString: () => docUri,
      },
    })
    expect(annotations.inPlace(docUri).replaced).toEqual([])
  })
})
