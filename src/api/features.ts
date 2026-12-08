import type { C8yRequest } from '../types'
import type { TenantData } from '../store'

/**
 * A feature toggle of the `features` world option, answered by
 * `GET /features` and `GET /features/{key}`.
 */
export interface C8yFeatureToggleInput {
  key: string
  active: boolean
  /**
   * @default 'GENERALLY_AVAILABLE'
   */
  phase?: typeof FEATURE_PHASES[number]
}

/**
 * The phases a feature toggle can be in.
 */
export const FEATURE_PHASES = ['IN_DEVELOPMENT', 'PRIVATE_PREVIEW', 'PUBLIC_PREVIEW', 'GENERALLY_AVAILABLE'] as const

function render(feature: Required<C8yFeatureToggleInput>): Record<string, unknown> {
  // verified: `name` and `description` after `strategy`; the fake has neither
  return { key: feature.key, phase: feature.phase, active: feature.active, strategy: 'DEFAULT', name: '', description: '' }
}

/**
 * `GET /features` and `GET /features/{key}` from the world's `features`
 * (verified: plain JSON ordered by key, no paging, query parameters ignored,
 * an unknown key answers an empty 404). The by-tenant endpoints are not emulated.
 * @param call - The request
 * @param segments - Decoded path segments
 * @param data - Data of the request's tenant
 */
export function features(call: C8yRequest, segments: string[], data: TenantData): Response | undefined {
  if (call.method !== 'GET') {
    return undefined
  }
  if (segments.length === 1) {
    return Response.json(data.world.features.map(render))
  }
  if (segments.length === 2) {
    const feature = data.world.features.find((item) => item.key === segments[1])
    return feature ? Response.json(render(feature)) : new Response(null, { status: 404 })
  }
  return undefined
}
