import type { Fixture, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from '../adapters/types'
import { resolveFixture } from './project'

/**
 * Builds a runtime from a fixture and waits for fixture loaders, async creation
 * and async runtime loading to settle before callers compare observations.
 */
export async function createRuntime(adapter: RuntimeAdapter, fixture: Fixture): Promise<RuntimeInstance> {
  const resolved: ResolvedFixture = await resolveFixture(fixture)
  const runtime = await adapter.create(resolved)
  await runtime.ready
  return runtime
}
