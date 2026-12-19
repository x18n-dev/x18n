import { describe, it } from 'vitest'

export type MatrixExclusionKind = 'invalid' | 'unsupported' | 'unknown' | 'divergence'

export interface MatrixAxis {
  readonly id: string
  readonly values: readonly string[]
}

export interface MatrixCase {
  readonly id: string
  /** The value this case assigns to every axis. */
  readonly at: Readonly<Record<string, string>>
  readonly run: () => void | Promise<void>
}

export interface MatrixExclusion {
  /** A partial axis assignment. Every combination it matches is accounted for without a case. */
  readonly when: Readonly<Record<string, string>>
  readonly kind: MatrixExclusionKind
  readonly reason: string
  readonly evidence?: string | undefined
}

export interface CaseMatrix {
  readonly id: string
  readonly axes: readonly MatrixAxis[]
  readonly cases: readonly MatrixCase[]
  readonly exclusions?: readonly MatrixExclusion[] | undefined
  /**
   * `catalog` (default) validates axis assignments and exclusions without requiring every combination.
   * `complete` requires every combination of axis values to have one case or one exclusion.
   * `values` requires every declared axis value to appear in at least one case or exclusion.
   */
  readonly coverage?: 'catalog' | 'complete' | 'values' | undefined
}

function combinations(axes: readonly MatrixAxis[]): Array<Record<string, string>> {
  let rows: Array<Record<string, string>> = [{}]
  for (const axis of axes) {
    rows = rows.flatMap(row => axis.values.map(value => ({ ...row, [axis.id]: value })))
  }
  return rows
}

function matches(assignment: Readonly<Record<string, string>>, when: Readonly<Record<string, string>>): boolean {
  return Object.entries(when).every(([axis, value]) => assignment[axis] === value)
}

function validateAxes(axes: readonly MatrixAxis[], errors: string[]): Map<string, Set<string>> {
  const valid = new Map<string, Set<string>>()
  for (const axis of axes) {
    if (valid.has(axis.id)) {
      errors.push(`duplicate axis "${axis.id}"`)
      continue
    }
    if (axis.values.length === 0)
      errors.push(`axis "${axis.id}" has no values`)
    const values = new Set(axis.values)
    if (values.size !== axis.values.length)
      errors.push(`axis "${axis.id}" has duplicate values`)
    valid.set(axis.id, values)
  }
  return valid
}

function validateAssignment(label: string, assignment: Readonly<Record<string, string>>, axes: readonly MatrixAxis[], valid: Map<string, Set<string>>, errors: string[], partial = false): void {
  for (const axis of axes) {
    const value = assignment[axis.id]
    if (value === undefined) {
      if (!partial)
        errors.push(`${label} does not assign axis "${axis.id}"`)
      continue
    }
    if (!valid.get(axis.id)?.has(value))
      errors.push(`${label} assigns unknown value "${value}" to axis "${axis.id}"`)
  }
  for (const axis of Object.keys(assignment)) {
    if (!valid.has(axis))
      errors.push(`${label} assigns unknown axis "${axis}"`)
  }
}

function validateCases(matrix: CaseMatrix, valid: Map<string, Set<string>>, errors: string[]): void {
  const seenIds = new Set<string>()
  for (const item of matrix.cases) {
    if (seenIds.has(item.id))
      errors.push(`duplicate case id "${item.id}"`)
    seenIds.add(item.id)
    validateAssignment(`case "${item.id}"`, item.at, matrix.axes, valid, errors)
  }
}

function validateExclusions(matrix: CaseMatrix, combos: Array<Record<string, string>>, valid: Map<string, Set<string>>, errors: string[]): void {
  const exclusions = matrix.exclusions ?? []
  exclusions.forEach((exclusion, index) => {
    const label = `exclusion #${index + 1} (${JSON.stringify(exclusion.when)})`
    validateAssignment(label, exclusion.when, matrix.axes, valid, errors, true)
    if (Object.keys(exclusion.when).length === 0)
      errors.push(`${label} matches every combination; use a case instead`)
    if (exclusion.reason.trim() === '')
      errors.push(`${label} has no reason`)
    if (!combos.some(combo => matches(combo, exclusion.when)))
      errors.push(`${label} matches no combination`)
  })
  for (const item of matrix.cases) {
    const conflict = exclusions.findIndex(exclusion => matches(item.at, exclusion.when))
    if (conflict !== -1)
      errors.push(`case "${item.id}" conflicts with exclusion #${conflict + 1}`)
  }
}

function completeCoverageError(matrix: CaseMatrix, combo: Record<string, string>): string | undefined {
  const exclusions = matrix.exclusions ?? []
  const matchingCases = matrix.cases.filter(item => matches(combo, item.at))
  const matchingExclusions = exclusions.filter(exclusion => matches(combo, exclusion.when))
  const label = matrix.axes.map(axis => `${axis.id}=${combo[axis.id]}`).join(', ')
  if (matchingCases.length + matchingExclusions.length === 0)
    return `uncovered cell: ${label}`
  if (matchingCases.length > 1)
    return `duplicate coverage for cell ${label}: ${matchingCases.map(item => item.id).join(', ')}`
  if (matchingCases.length === 1 && matchingExclusions.length > 0)
    return `cell ${label} is both a case and an exclusion`
  if (matchingExclusions.length > 1)
    return `cell ${label} matches more than one exclusion`
  return undefined
}

function checkCoverage(matrix: CaseMatrix, combos: Array<Record<string, string>>, errors: string[]): void {
  const mode = matrix.coverage ?? 'catalog'
  if (mode === 'catalog')
    return
  if (mode === 'complete') {
    for (const combo of combos) {
      const error = completeCoverageError(matrix, combo)
      if (error)
        errors.push(error)
    }
    return
  }
  const exclusions = matrix.exclusions ?? []
  for (const axis of matrix.axes) {
    for (const value of axis.values) {
      const coveredByCase = matrix.cases.some(item => item.at[axis.id] === value)
      const coveredByExclusion = exclusions.some(exclusion => exclusion.when[axis.id] === value)
      if (!coveredByCase && !coveredByExclusion)
        errors.push(`axis value "${axis.id}=${value}" appears in no case or exclusion`)
    }
  }
}

export function checkMatrix(matrix: CaseMatrix): void {
  const errors: string[] = []
  const valid = validateAxes(matrix.axes, errors)
  const combos = combinations(matrix.axes)
  validateCases(matrix, valid, errors)
  validateExclusions(matrix, combos, valid, errors)
  checkCoverage(matrix, combos, errors)
  if (errors.length > 0)
    throw new Error(`[${matrix.id}] matrix coverage failed:\n- ${errors.join('\n- ')}`)
}

export function defineMatrixSuite(matrix: CaseMatrix): void {
  describe(matrix.id, () => {
    it('accounts for every declared cell or axis value', () => {
      checkMatrix(matrix)
    })
    for (const item of matrix.cases)
      it(item.id, item.run)
  })
}
