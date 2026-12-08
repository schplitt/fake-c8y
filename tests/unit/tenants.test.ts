/**
 * A request never creates a tenant (verified): credentials of an unknown
 * tenant answer 401, and `targetTenant` is not read.
 */
import { expect, it } from 'vitest'
import { createWorld } from '../../src'

it('answers credentials of an unknown tenant with 401 and creates nothing', async () => {
  const base = createWorld()
  base.device({ name: 'own' })
  const fork = base.fork()
  const response = await fork.fetch(new Request(`${fork.baseUrl}/inventory/managedObjects`, { headers: { accept: 'application/json', authorization: `Basic ${btoa('t000000/alice:pw')}` } }))
  expect(response.status).toBe(401)
  expect(await response.json()).toMatchObject({ error: 'security/Unauthorized', message: 'Invalid credentials!' })
  expect(fork.diff()).toEqual({ tenants: {}, options: [] })
  expect(fork.snapshot().tenants.map((tenant) => tenant.tenant)).toEqual([fork.tenant])
})

it('ignores targetTenant', async () => {
  const base = createWorld()
  base.device({ name: 'own' })
  const fork = base.fork()
  const response = await fork.fetch(new Request(`${fork.baseUrl}/inventory/managedObjects?targetTenant=t999`, { headers: { accept: 'application/json' } }))
  expect((await response.json()).managedObjects.map((item: { name: string }) => item.name)).toEqual(['own'])
  expect(fork.diff()).toEqual({ tenants: {}, options: [] })
})

it('ignores targetTenant where the spec lists it (editable answers 403 like without it)', async () => {
  const world = createWorld()
  world.options.set('alpha', 'one', { category: 'ctr' })
  const response = await world.fetch(new Request(`${world.baseUrl}/tenant/options/ctr/alpha/editable?targetTenant=${world.tenant}`, {
    method: 'PUT',
    headers: { 'accept': 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ editable: 'false' }),
  }))
  expect(response.status).toBe(403)
  expect((await response.json()).error).toBe('security/Forbidden')
  expect(world.unhandled).toEqual([])
})

it('accepts credentials of the subscribed tenants and of tenants with data', async () => {
  const world = createWorld({ subscriptions: [{ tenant: 't12345', user: 'service_t12345', password: 'p' }, { tenant: 't2', user: 'service_t2', password: 'p' }] })
  world.device({ tenant: 't3', name: 'other' })
  for (const prefix of ['t2', 't3']) {
    const response = await world.fetch(new Request(`${world.baseUrl}/inventory/managedObjects`, { headers: { accept: 'application/json', authorization: `Basic ${btoa(`${prefix}/u:pw`)}` } }))
    expect(response.status).toBe(200)
  }
})

it('reports the domain option as domainName for every tenant, keeps it in forks and after reset, and leaves baseUrl unchanged', async () => {
  const domainOf = async (world: ReturnType<typeof createWorld>, tenant: string) => {
    const response = await world.fetch(new Request(`${world.baseUrl}/tenant/currentTenant`, { headers: { accept: 'application/json', authorization: `Basic ${btoa(`${tenant}/u:pw`)}` } }))
    expect(response.status).toBe(200)
    return (await response.json()).domainName
  }
  expect(await domainOf(createWorld({ baseUrl: 'http://localhost:8080/' }), 't12345')).toBe('localhost:8080')

  const subscriptions = [{ tenant: 't12345', user: 'service_t12345', password: 'p' }, { tenant: 't2', user: 'service_t2', password: 'p' }]
  const world = createWorld({ domain: 'mock.localhost', subscriptions })
  expect(world.baseUrl).toBe('https://t12345.cumulocity.test')
  expect(await domainOf(world, 't12345')).toBe('mock.localhost')
  expect(await domainOf(world, 't2')).toBe('mock.localhost')
  world.reset()
  expect(await domainOf(world, 't2')).toBe('mock.localhost')
  const fork = world.fork()
  expect(await domainOf(fork, 't2')).toBe('mock.localhost')
  fork.reset()
  expect(await domainOf(fork, 't12345')).toBe('mock.localhost')
})
