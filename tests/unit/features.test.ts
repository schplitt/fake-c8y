/**
 * The `features` world option: GET /features and GET /features/{key}, kept
 * by forks and reset().
 */
import type { C8yFeatureToggleInput, World } from '../../src'
import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src'

async function get(world: World, path: string): Promise<Response> {
  return world.fetch(new Request(`${world.baseUrl}${path}`, { headers: { accept: 'application/json' } }))
}

describe('features', () => {
  it('answers no features without the option', async () => {
    const response = await get(createWorld(), '/features')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([])
  })

  it('answers the features ordered by key, with the default phase and strategy and an empty name and description', async () => {
    const world = createWorld({
      features: [
        { key: 'ui.datapoint-graph.v2', active: true },
        { key: 'some.preview', active: false, phase: 'PUBLIC_PREVIEW' },
      ],
    })
    const response = await get(world, '/features?pageSize=1')
    expect(response.headers.get('content-type')).toBe('application/json')
    const body = await response.json()
    expect(body).toEqual([
      { key: 'some.preview', phase: 'PUBLIC_PREVIEW', active: false, strategy: 'DEFAULT', name: '', description: '' },
      { key: 'ui.datapoint-graph.v2', phase: 'GENERALLY_AVAILABLE', active: true, strategy: 'DEFAULT', name: '', description: '' },
    ])
    expect(Object.keys(body[0])).toEqual(['key', 'phase', 'active', 'strategy', 'name', 'description'])

    const one = await get(world, '/features/some.preview')
    expect(one.status).toBe(200)
    expect(one.headers.get('content-type')).toBe('application/json')
    expect(await one.json()).toEqual({ key: 'some.preview', phase: 'PUBLIC_PREVIEW', active: false, strategy: 'DEFAULT', name: '', description: '' })
  })

  it('orders by code units, like the platform', async () => {
    const world = createWorld({ features: [{ key: 'data.b', active: true }, { key: 'data-prep', active: true }, { key: 'Z', active: true }, { key: 'data.a', active: true }] })
    expect((await (await get(world, '/features')).json()).map((feature: { key: string }) => feature.key)).toEqual(['Z', 'data-prep', 'data.a', 'data.b'])
  })

  it('copies the input when the world is created', async () => {
    const input: C8yFeatureToggleInput[] = [{ key: 'a', active: true }]
    const world = createWorld({ features: input })
    input[0]!.active = false
    expect(await (await get(world, '/features/a')).json()).toMatchObject({ active: true })
  })

  it('answers an empty 404 for an unknown key', async () => {
    const world = createWorld({ features: [{ key: 'a', active: true }] })
    const response = await get(world, '/features/b')
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toBeNull()
    expect(await response.text()).toBe('')
    expect(world.unhandled).toEqual([])
  })

  it('does not emulate the by-tenant endpoints', async () => {
    const world = createWorld({ features: [{ key: 'a', active: true }] })
    expect((await get(world, '/features/a/by-tenant')).status).toBe(501)
    expect(world.unhandled.map((call) => call.kind)).toEqual(['endpoint'])
  })

  it('throws a TypeError for a duplicate key, an empty or non-string key, a non-boolean active, or an unknown phase', () => {
    expect(() => createWorld({ features: [{ key: 'a', active: true }, { key: 'a', active: false }] })).toThrow(TypeError)
    expect(() => createWorld({ features: [{ key: '', active: true }] })).toThrow(TypeError)
    expect(() => createWorld({ features: [{ key: 1 as unknown as string, active: true }] })).toThrow(TypeError)
    expect(() => createWorld({ features: [{ key: 'a', active: 'true' as unknown as boolean }] })).toThrow(TypeError)
    expect(() => createWorld({ features: [{ key: 'a', active: true, phase: 'BETA' as unknown as 'PUBLIC_PREVIEW' }] })).toThrow(TypeError)
  })

  it('is kept by forks and reset()', async () => {
    const world = createWorld({ features: [{ key: 'a', active: true }] })
    const expected = await (await get(world, '/features')).json()
    world.reset()
    expect(await (await get(world, '/features')).json()).toEqual(expected)
    const fork = world.fork()
    expect(await (await get(fork, '/features')).json()).toEqual(expected)
    fork.reset()
    expect(await (await get(fork, '/features')).json()).toEqual(expected)
  })
})
