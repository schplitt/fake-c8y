/**
 * `GET /tenant/security-options/{category}/{key}`: a tenant option of
 * category `password`, read by every user; other categories answer 401.
 */
import type { World } from '../../src'
import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src'

function read(world: World, category: string, key: string): Promise<Response> {
  return world.fetch(new Request(`${world.baseUrl}/tenant/security-options/${category}/${key}`, { headers: { accept: 'application/json' } }))
}

describe('security options', () => {
  it('answers a tenant option of category password', async () => {
    const world = createWorld()
    world.options.set('limit.validity', '90', { category: 'password' })
    const response = await read(world, 'password', 'limit.validity')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/vnd.com.nsn.cumulocity.option+json;charset=UTF-8;ver=0.9')
    expect(await response.json()).toEqual({ self: `${world.baseUrl}/tenant/options/password/limit.validity`, category: 'password', key: 'limit.validity', value: '90' })
  })

  it('answers 404 for a missing option, also one that is only a system option', async () => {
    const world = createWorld({ systemOptions: [{ category: 'password', key: 'limit.validity', value: '90' }] })
    const response = await read(world, 'password', 'limit.validity')
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'options/Not Found', message: 'Unable to find option by given key: password/limit.validity' })
    expect((await read(world, 'password', 'enforce.strength')).status).toBe(404)
    expect(world.coverage().valid).toBe(true)
  })

  it('answers 401 without a message for any other category', async () => {
    const world = createWorld()
    world.options.set('enabled', 'true', { category: 'two-factor-authentication' })
    const response = await read(world, 'two-factor-authentication', 'enabled')
    expect(response.status).toBe(401)
    expect(response.headers.get('content-type')).toBe('application/vnd.com.nsn.cumulocity.error+json;charset=UTF-8;ver=0.9')
    expect(await response.json()).toEqual({ error: 'Permitted to search only through security options/Unauthorized', info: 'https://cumulocity.com/api/core/' })
  })

  it('reads the fork\'s own options and keeps the base unchanged', async () => {
    const base = createWorld()
    base.options.set('limit.validity', '90', { category: 'password' })
    const fork = base.fork()
    fork.options.set('limit.validity', '30', { category: 'password' })
    expect((await (await read(fork, 'password', 'limit.validity')).json()).value).toBe('30')
    expect((await (await read(base, 'password', 'limit.validity')).json()).value).toBe('90')
    fork.reset()
    expect((await (await read(fork, 'password', 'limit.validity')).json()).value).toBe('90')
  })
})
