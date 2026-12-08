/**
 * The `systemOptions` world option: laid over the default system options by
 * category and key, kept by forks and reset().
 */
import type { C8ySystemOptionInput, World } from '../../src'
import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src'
import { SYSTEM_OPTIONS } from '../../src/api/tenant'

async function list(world: World): Promise<C8ySystemOptionInput[]> {
  const response = await world.fetch(new Request(`${world.baseUrl}/tenant/system/options`, { headers: { accept: 'application/json' } }))
  expect(response.status).toBe(200)
  return (await response.json()).options
}

async function byKey(world: World, category: string, key: string): Promise<Response> {
  return world.fetch(new Request(`${world.baseUrl}/tenant/system/options/${category}/${key}`, { headers: { accept: 'application/json' } }))
}

describe('systemOptions', () => {
  it('answers the defaults without the option', async () => {
    expect(await list(createWorld())).toEqual(SYSTEM_OPTIONS)
  })

  it('replaces a default in place and appends new ones', async () => {
    const world = createWorld({
      systemOptions: [
        { category: 'password', key: 'limit.validity', value: '90' },
        { category: 'system', key: 'version', value: '2026.500.0' },
      ],
    })
    const options = await list(world)
    const index = SYSTEM_OPTIONS.findIndex((option) => option.category === 'system' && option.key === 'version')
    expect(options).toHaveLength(SYSTEM_OPTIONS.length + 1)
    expect(options[index]).toEqual({ category: 'system', key: 'version', value: '2026.500.0' })
    expect(options.at(-1)).toEqual({ category: 'password', key: 'limit.validity', value: '90' })
    expect(options.slice(0, -1).filter((_, i) => i !== index)).toEqual(SYSTEM_OPTIONS.filter((_, i) => i !== index))

    const added = await byKey(world, 'password', 'limit.validity')
    expect(added.status).toBe(200)
    expect(await added.json()).toEqual({ category: 'password', key: 'limit.validity', value: '90' })
    expect(await (await byKey(world, 'system', 'version')).json()).toEqual({ category: 'system', key: 'version', value: '2026.500.0' })
  })

  it('allows an empty value', async () => {
    const world = createWorld({ systemOptions: [{ category: 'a', key: 'b', value: '' }] })
    expect(await (await byKey(world, 'a', 'b')).json()).toEqual({ category: 'a', key: 'b', value: '' })
  })

  it('throws a TypeError for a duplicate category and key', () => {
    expect(() => createWorld({ systemOptions: [{ category: 'a', key: 'b', value: '1' }, { category: 'a', key: 'b', value: '2' }] })).toThrow(TypeError)
  })

  it('throws a TypeError for an empty or non-string category or key, or a non-string value', () => {
    expect(() => createWorld({ systemOptions: [{ category: '', key: 'b', value: '1' }] })).toThrow(TypeError)
    expect(() => createWorld({ systemOptions: [{ category: 'a', key: '', value: '1' }] })).toThrow(TypeError)
    expect(() => createWorld({ systemOptions: [{ category: 1 as unknown as string, key: 'b', value: '1' }] })).toThrow(TypeError)
    expect(() => createWorld({ systemOptions: [{ category: 'a', key: null as unknown as string, value: '1' }] })).toThrow(TypeError)
    expect(() => createWorld({ systemOptions: [{ category: 'a', key: 'b', value: 1 as unknown as string }] })).toThrow(TypeError)
  })

  it('is kept by forks and reset()', async () => {
    const world = createWorld({ systemOptions: [{ category: 'a', key: 'b', value: 'c' }] })
    const expected = await list(world)
    world.reset()
    expect(await list(world)).toEqual(expected)
    const fork = world.fork()
    expect(await list(fork)).toEqual(expected)
    fork.reset()
    expect(await list(fork)).toEqual(expected)
  })
})
