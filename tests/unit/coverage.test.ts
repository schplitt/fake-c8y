/**
 * world.coverage(): did a trial stay inside the emulation?
 */
import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src'
import type { World } from '../../src'

const get = (world: World, path: string, method = 'GET') => world.fetch(new Request(`${world.baseUrl}${path}`, { method }))

describe('coverage', () => {
  it('stays valid for requests the platform also rejects', async () => {
    const world = createWorld({ unsupported: 'platform' })
    expect((await get(world, '/inventory/managedObjects')).status).toBe(200)
    expect((await get(world, '/inventory/nothingHere')).status).toBe(404)
    expect((await get(world, '/inventory/managedObjects', 'PATCH')).status).toBe(405)
    const service = await get(world, '/service/dtm/assets')
    expect(service.status).toBe(404)
    expect(await service.json()).toMatchObject({ error: 'microservice/Not Found', message: 'Microservice dtm not found.' })
    const coverage = world.coverage()
    expect(coverage.valid).toBe(true)
    expect(coverage.unhandled).toEqual([])
    expect(coverage.platformErrors.map(({ method, path, status }) => [method, path, status])).toEqual([
      ['GET', '/inventory/nothingHere', 404],
      ['PATCH', '/inventory/managedObjects', 405],
      ['GET', '/service/dtm/assets', 404],
    ])
  })

  it('turns invalid for what the fake cannot answer, by kind', async () => {
    const world = createWorld({ unsupported: 'platform' })
    const pump = world.device({ name: 'Pump' })
    expect((await get(world, '/application/applications/1/versions')).status).toBe(501)
    const subscription = { context: 'mo', source: { id: pump }, subscription: 'children', subscriptionFilter: { apis: ['eventsWithChildren'] } }
    expect((await world.fetch(new Request(`${world.baseUrl}/notification2/subscriptions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(subscription) }))).status).toBe(501)
    expect((await get(world, '/nowhere/assets')).status).toBe(501)
    const coverage = world.coverage()
    expect(coverage.valid).toBe(false)
    expect(coverage.unhandled.map(({ path, kind }) => [path, kind])).toEqual([
      ['/application/applications/1/versions', 'endpoint'],
      ['/notification2/subscriptions', 'feature'],
      ['/nowhere/assets', 'outside-spec'],
    ])

    world.reset()
    expect(world.coverage()).toEqual({ valid: true, unhandled: [], platformErrors: [] })
  })

  it('treats real endpoints outside the spec as not emulated', async () => {
    const reported: Array<[string, string]> = []
    const world = createWorld({ unsupported: 'platform', onUnsupported: (request) => reported.push([request.path, request.kind]) })
    const pump = world.device({ name: 'Pump' })
    const options = await get(world, '/tenant/security-options/password/limit.validity')
    expect(options.status).toBe(501)
    expect((await get(world, '/tenant/security-options')).status).toBe(501)
    // an existing path in the spec with a method only outside it
    expect((await get(world, '/devicecontrol/newDeviceRequests/acceptAll', 'POST')).status).toBe(501)
    expect((await get(world, `/inventory/managedObjects/${pump}/kpis`)).status).toBe(501)
    // another method on a listed path is still the platform's 405
    expect((await get(world, '/user/passwordReset', 'DELETE')).status).toBe(405)
    const coverage = world.coverage()
    expect(coverage.valid).toBe(false)
    const unhandled: Array<[string, string]> = [
      ['/tenant/security-options/password/limit.validity', 'endpoint'],
      ['/tenant/security-options', 'endpoint'],
      ['/devicecontrol/newDeviceRequests/acceptAll', 'endpoint'],
      [`/inventory/managedObjects/${pump}/kpis`, 'endpoint'],
    ]
    expect(coverage.unhandled.map(({ path, kind }) => [path, kind])).toEqual(unhandled)
    expect(reported).toEqual(unhandled)
    expect(coverage.platformErrors.map(({ method, path, status }) => [method, path, status])).toEqual([['DELETE', '/user/passwordReset', 405]])
  })

  it('records the empty 404 that replaces a handler error in platformErrors', async () => {
    const world = createWorld({ unsupported: 'platform' })
    const pump = world.device({ name: 'Pump' })
    // the inventory handler answers this path before the spec check does
    const path = `/inventory/managedObjects/${pump}/childDevices/1/nothing`
    const response = await get(world, path)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
    const coverage = world.coverage()
    expect(coverage.valid).toBe(true)
    expect(coverage.platformErrors.map(({ method, path, status }) => [method, path, status])).toEqual([['GET', path, 404]])
  })

  it('is per fork', async () => {
    const base = createWorld()
    const [a, b] = [base.fork(), base.fork()]
    await get(a!, '/application/applications/1/versions')
    expect(a!.coverage().valid).toBe(false)
    expect(b!.coverage().valid).toBe(true)
  })
})
