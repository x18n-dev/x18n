import type { ExtractCandidate, ExtractSelection, ExtractSelectionInput } from '@x18n/builtins/extractors'
import type { Decision, EditOp, FileChange, Fix, KeyString, LocaleCode, MessageLeaf, MessageRef, MessageState, PlaceholderProblem, Project, ProjectExplanation, ReviewState, ReviewThread, ReviewType, Severity, TextRange, UsageKind, WireDiagnostic } from '@x18n/core'
// Puts `devframe` into every program that sees these types, so the augmentation below resolves (the SPA only imports `devframe/client`).
import type {} from 'devframe'

/** A loaded project as the UI sees it. */
export interface UiProject {
  readonly name: string
  /** Absolute root. */
  readonly root: string
  readonly project: Project
}

/** A file position in a project, for "open in editor". */
export interface UiLocation {
  readonly project: UiProject
  /** Path relative to the project root. */
  readonly path: string
  /** 1-based. */
  readonly line: number
  /** 1-based. */
  readonly column: number
}

/** ---- Inputs ---- */
export interface ProjectQuery {
  /** Project name; may be omitted when the workspace has one project. */
  readonly project?: string | undefined
}

export interface KeyQuery extends ProjectQuery {
  readonly key: KeyString
  /** The source file that owns the message, for a component's own block. Without it the key is a shared one. */
  readonly file?: string | undefined
}

export interface DiagnosticQuery extends ProjectQuery {
  /** Only diagnostics with one of these codes. */
  readonly codes?: readonly string[] | undefined
  /** Only diagnostics of this locale. */
  readonly locale?: LocaleCode | undefined
  /** Zero-based page of `diagnosticPageSize` items; default 0. */
  readonly page?: number | undefined
}

export interface UsageQuery extends ProjectQuery {
  readonly key?: KeyString | undefined
  readonly path?: string | undefined
  /** Only usages the given host file owns. Without it, every usage of the key, whichever layer reads it. */
  readonly file?: string | undefined
}

export interface PromptQuery extends ProjectQuery {
  readonly locale: LocaleCode
  readonly keys?: string | readonly KeyString[] | undefined
  readonly namespace?: string | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
  /** Also translate stale translations. */
  readonly stale?: boolean | undefined
  /** Also translate values that checks report in the locale: every check, or these check ids. */
  readonly check?: boolean | readonly string[] | undefined
  /** Values of related locales next to each message: picked (`true`, default), these locales, or none (`false`). */
  readonly related?: boolean | readonly LocaleCode[] | undefined
}

/** Edit ops the UI and agents send; extraction has its own functions. */
export type UiEditOp = Exclude<EditOp, { readonly type: 'extract' | 'format' }>

export interface PlanQuery extends ProjectQuery {
  readonly ops: readonly UiEditOp[]
  /** Decision id to option id for this preview. */
  readonly answers?: Readonly<Record<string, string>> | undefined
}

export interface ApplyQuery extends PlanQuery {
  /** Decision id to option id; unanswered decisions take their default. */
  readonly answers?: Readonly<Record<string, string>> | undefined
  /** Write values whose placeholders differ from the source value. */
  readonly force?: boolean | undefined
}

export interface ReviewQuery extends ProjectQuery {
  readonly key?: KeyString | undefined
  /** Only threads of one layer: those the given host file owns. Without it, every layer. */
  readonly file?: string | undefined
  readonly locale?: LocaleCode | undefined
  /** Only unresolved comments. */
  readonly open?: boolean | undefined
}

export interface ExtractQuery extends ProjectQuery {
  readonly files?: readonly string[] | undefined
}

export type ExtractPlanItem = Pick<ExtractCandidate, 'path' | 'range' | 'original' | 'key' | 'value' | 'replacement' | 'imports'>

export interface ExtractSelectionQuery extends ProjectQuery {
  readonly items: readonly ExtractSelectionInput[]
}

export interface ExtractApplyQuery extends ProjectQuery {
  readonly items: readonly ExtractPlanItem[]
}

export interface OpenQuery extends ProjectQuery {
  readonly path: string
  readonly line: number
  readonly column: number
}

interface PageQuery {
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
}

export interface AgentKeysQuery extends ProjectQuery, PageQuery {
  readonly glob?: string | undefined
  readonly missing?: LocaleCode | undefined
  readonly unused?: boolean | undefined
  readonly namespace?: string | undefined
  readonly values?: boolean | undefined
}

export interface AgentSearchQuery extends ProjectQuery, PageQuery {
  readonly query: string
  readonly exact?: boolean | undefined
  readonly matchTemplates?: boolean | undefined
}

export interface AgentUsagesQuery extends UsageQuery, PageQuery {}

export interface AgentCheckQuery extends ProjectQuery, PageQuery {
  readonly only?: readonly string[] | undefined
  readonly locale?: readonly LocaleCode[] | undefined
}

export interface AgentSetQuery extends ProjectQuery {
  readonly messages: Readonly<Record<LocaleCode, Readonly<Record<string, MessageLeaf>>>>
  /** The source file that owns the messages, for a component's own block. Without it the keys are shared ones. */
  readonly file?: string | undefined
  readonly force?: boolean | undefined
}

interface Confirmable {
  readonly confirm?: boolean | undefined
  readonly answers?: Readonly<Record<string, string>> | undefined
}

export interface AgentRenameQuery extends ProjectQuery, Confirmable {
  readonly from: KeyString
  readonly to: KeyString
  readonly usages?: boolean | undefined
}

export interface AgentReviewQuery extends ProjectQuery {
  readonly key: KeyString
  /** The source file that owns the message in the file layer. Without it the key is a global one. */
  readonly file?: string | undefined
  readonly locale: LocaleCode
  readonly review: ReviewType
  readonly text?: string | undefined
  readonly suggestion?: string | undefined
}

export interface AgentDeleteQuery extends ProjectQuery, Confirmable {
  readonly key: KeyString
  /** The source file that owns the message in the file layer. Without it the key is a global one. */
  readonly file?: string | undefined
  readonly locales?: readonly LocaleCode[] | undefined
}

/** Bulk delete of unused keys: a dry run, or the write with `confirm`. */
export interface UnusedDeletionQuery extends ProjectQuery, Confirmable {
  readonly glob?: string | undefined
  readonly namespace?: string | undefined
}

/** ---- Outputs ---- */
/** When a message last changed, from the history providers (git). */
export interface HistoryView {
  /** Milliseconds since the epoch; null for a local change the provider does not know yet. */
  readonly at: number | null
  /** Commit sha or another provider revision. */
  readonly revision: string | undefined
  readonly author: string | undefined
}

/** The messages one revision changed. */
export interface ChangeGroup extends HistoryView {
  /** The first keys by name, each with every locale the revision touched. */
  readonly keys: readonly { readonly key: KeyString, readonly file?: string | undefined, readonly locales: readonly LocaleCode[] }[]
  /** How many keys the revision changed in all. */
  readonly total: number
}

export interface LocaleSummary {
  readonly code: LocaleCode
  readonly displayName: string | undefined
  readonly flag: string | undefined
  readonly total: number
  readonly translated: number
  readonly missing: number
  readonly empty: number
  /** Translations older than their source message. */
  readonly outdated: number
  /** Translations that are not outdated and that the format marks `needs-review`. */
  readonly needsReview: number
  /** Translations that are not outdated and that the format marks `reviewed`. */
  readonly reviewed: number
  /** One decimal, rounded down. */
  readonly percent: number
}

export interface DiagnosticCounts {
  readonly errors: number
  readonly warnings: number
  /** Infos and hints. */
  readonly infos: number
  readonly byCode: readonly DiagnosticCount[]
}

export interface ProjectSummary {
  readonly name: string
  readonly sourceLocale: LocaleCode
  readonly namespaced: boolean
  readonly locales: readonly LocaleSummary[]
  readonly resources: number
  readonly keys: number
  readonly sharedKeys: number
  readonly scopedKeys: number
  readonly usages: number
  readonly sharedUsages: number
  readonly scopedUsages: number
  readonly diagnostics: DiagnosticCounts
  /** Presets that are listed in the config or detected. */
  readonly presets: readonly string[]
  /** The latest revisions in history, local changes first. */
  readonly changes: readonly ChangeGroup[]
  /** Threads with open comments; undefined when reviews are off. */
  readonly reviews: number | undefined
}

export interface ProjectList {
  readonly projects: readonly ProjectSummary[]
  readonly openInEditor: boolean
}

export interface KeyRow {
  readonly key: KeyString
  /** The source file that owns the message, when it belongs to the file layer. */
  readonly file?: string | undefined
  /** Code uses the key, but no locale defines it. */
  readonly missingKey?: boolean | undefined
  readonly namespace: string | undefined
  /** Display label of the key from the format. */
  readonly label: string | undefined
  /** Stored value per locale; locales without the key are absent. */
  readonly values: Readonly<Record<LocaleCode, MessageLeaf>>
  /** Locales where the key is missing or empty. */
  readonly missing: readonly LocaleCode[]
  readonly unused: boolean
  readonly diagnostics: number
  /** Locales whose translation is older than the source message. */
  readonly outdated: readonly LocaleCode[]
  /** The latest change in any locale (ms); local changes count as now. */
  readonly changedAt: number | undefined
  /** Review state per locale with open comments. */
  readonly reviews: Readonly<Record<LocaleCode, ReviewState>>
  /** Translation state per locale whose format reports one. */
  readonly states: Readonly<Record<LocaleCode, MessageState>>
}

export interface KeyTable {
  readonly project: string
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  readonly rows: readonly KeyRow[]
  /** Scanned files with at least one usage, including files with no definite key match. */
  readonly sourceFiles?: readonly {
    readonly path: string
    /** Each message that a call in this file definitely reads, once per layer. */
    readonly messages: readonly MessageRef[]
    readonly dynamic: boolean
  }[]
}

/** Lines of code around a position. */
export interface Snippet {
  /** 1-based number of the first line. */
  readonly line: number
  readonly lines: readonly string[]
}

export interface UsageView {
  readonly key: KeyString | undefined
  /** The source file that owns the message a file layer usage reads. */
  readonly file?: string | undefined
  /** The host file of the message this call resolves to, undefined for the shared layer (and for a call whose key is missing). */
  readonly messageFile?: string | undefined
  readonly raw: string
  readonly path: string
  /** 1-based. */
  readonly line: number
  /** 1-based. */
  readonly column: number
  /** Characters of the key text at `column`, for highlighting. */
  readonly length: number
  readonly kind: UsageKind
  readonly dynamic: false | 'prefix' | 'unknown'
  /** True for prefix usages that may refer to the key. */
  readonly possible: boolean
  readonly snippet: Snippet
  /** Fixes that add or repair this usage, such as the missing-key fix. */
  readonly fixes?: readonly Fix[] | undefined
}

export interface MessageView {
  readonly locale: LocaleCode
  readonly value: MessageLeaf
  readonly path: string
  readonly line: number
  /** Placeholders in a string value, with offsets in the value. */
  readonly placeholders: readonly ({ readonly text: string } & TextRange)[]
  readonly changed: HistoryView | undefined
  /** Older than the source message. */
  readonly outdated: boolean
  /** For an outdated translation: the source value when it last changed, when known. */
  readonly sourceThen: string | undefined
  /** How far the translation got, as the resource records it. */
  readonly state: MessageState | undefined
  /** What the resource says about the message for translators. */
  readonly description: string | undefined
}

export interface KeyDetail {
  readonly project: string
  readonly key: KeyString
  /** The source file that owns this message, when it belongs to the file layer. */
  readonly file?: string | undefined
  readonly namespace: string | undefined
  /** Display label of the key from the format. */
  readonly label: string | undefined
  readonly messages: readonly MessageView[]
  readonly missing: readonly LocaleCode[]
  /** The calls that resolve to this message. */
  readonly usages: readonly UsageView[]
  /** The calls of the same spelling that resolve to another layer of the project. */
  readonly otherUsages: readonly KeyDetailUsageGroup[]
  readonly diagnostics: readonly WireDiagnostic[]
  /** Every thread, resolved comments included. */
  readonly reviews: readonly ReviewThread[]
}

/** The calls of one key spelling that resolve to one layer other than the message a detail page shows. */
export interface KeyDetailUsageGroup {
  /** The host file of the layer, undefined for the shared layer. */
  readonly file: string | undefined
  readonly usages: readonly UsageView[]
}

export interface DiagnosticCount {
  readonly code: string
  readonly severity: Severity
  readonly count: number
}

/** One page of the diagnostics that match a query, errors first. */
export interface DiagnosticPage {
  readonly project: string
  /** Diagnostics that match the query, on every page. */
  readonly total: number
  readonly page: number
  readonly pageSize: number
  /** Counts per code of the diagnostics that match the locale, whatever the codes asked for. */
  readonly byCode: readonly DiagnosticCount[]
  readonly items: readonly WireDiagnostic[]
}

export interface AnalysisView {
  readonly project: string
  readonly unused: readonly KeyString[]
  /** The unused messages by identity: a key one layer still reads is listed here for the layer that does not. */
  readonly unusedMessages: readonly MessageRef[]
  /** Usages whose key is not defined in the source locale. */
  readonly undefinedUsages: readonly UsageView[]
}

export type ExplainView = Omit<ProjectExplanation, 'root'>

export interface ExplainList {
  readonly projects: readonly ExplainView[]
}

export interface ChangeView {
  readonly type: FileChange['type']
  readonly path: string
}

export interface PlanView {
  readonly keys: readonly KeyString[]
  readonly warnings: readonly string[]
  readonly decisions: readonly Decision[]
  readonly changes: readonly ChangeView[]
  /** Set values whose placeholders differ from the source value. */
  readonly problems: readonly PlaceholderProblem[]
}

export interface ApplyView extends PlanView {
  /** False when placeholder problems blocked the write. */
  readonly applied: boolean
  readonly revision: number
}

export interface UnusedDeletionView extends ApplyView {
  /** Messages the plan deletes, sorted, with the host file of each message and the locale and file of each value. */
  readonly deleted: readonly { readonly key: KeyString, readonly file?: string | undefined, readonly messages: readonly { readonly locale: LocaleCode, readonly path: string }[] }[]
  /** Unused messages left alone because fully dynamic usages in a scope may reach them, sorted. */
  readonly kept: readonly { readonly key: KeyString, readonly file?: string | undefined, readonly usages: readonly UsageView[] }[]
}

/** Shared state `x18n:state`: bumps on every change in any project. Mutable: it is the draft type of `mutate`. */
export interface X18nState {
  revision: number
  changedKeys: KeyString[]
}

declare module 'devframe' {
  interface DevframeRpcServerFunctions {
    'x18n:project': () => ProjectList
    'x18n:keys': (query: ProjectQuery) => KeyTable
    'x18n:key': (query: KeyQuery) => KeyDetail | null
    'x18n:usages': (query: UsageQuery) => UsageView[]
    'x18n:analysis': (query: ProjectQuery) => AnalysisView
    'x18n:diagnostics': (query: DiagnosticQuery) => DiagnosticPage
    'x18n:explain': () => ExplainList
    'x18n:reviews': (query: ReviewQuery) => ReviewThread[]
    'x18n:translate-prompt': (query: PromptQuery) => string
    'x18n:plan': (query: PlanQuery) => PlanView
    'x18n:apply': (query: ApplyQuery) => Promise<ApplyView>
    'x18n:extract-selections': (query: ExtractQuery) => ExtractSelection[]
    'x18n:extract-selected': (query: ExtractSelectionQuery) => Promise<ApplyView>
    'x18n:extract-candidates': (query: ExtractQuery) => ExtractCandidate[]
    'x18n:extract-apply': (query: ExtractApplyQuery) => Promise<ApplyView>
    'x18n:delete-unused': (query: UnusedDeletionQuery) => Promise<UnusedDeletionView>
    'x18n:open-in-editor': (query: OpenQuery) => Promise<void>
  }
  interface DevframeRpcSharedStates {
    'x18n:state': X18nState
  }
}
