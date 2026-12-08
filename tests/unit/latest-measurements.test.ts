// Latest measurements (`c8y_LatestMeasurements`) fed from the tenant options
// of category `measurement.series.latestvalue`, and the previous ones
// (`c8y_PreviousMeasurements`): filters, seeds, TRANSIENT rollback, forks,
// and snapshots. The platform behavior itself is checked by
// the contract scenario in tests/contract/scenarios/inventory-details.ts.
import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src'

type World = ReturnType<typeof createWorld>

const CATEGORY = 'measurement.series.latestvalue'
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString()

async function call(world: World, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await world.fetch(new Request(`${world.baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'accept': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }))
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : undefined }
}

async function enable(world: World, ...keys: string[]) {
  for (const key of keys) {
    expect((await call(world, 'POST', '/tenant/options', { category: CATEGORY, key, value: 'true' })).status).toBe(200)
  }
}

function measure(world: World, source: string, minute: number, fragments: Record<string, unknown>, headers: Record<string, string> = {}) {
  return call(world, 'POST', '/measurement/measurements', { source: { id: source }, type: 't', time: at(minute), ...fragments }, headers)
}

const latest = async (world: World, id: string) => (await call(world, 'GET', `/inventory/managedObjects/${id}?withLatestValues=true`)).body.c8y_LatestMeasurements
const previous = async (world: World, id: string) => (await call(world, 'GET', `/inventory/managedObjects/${id}?withLatestValues=true`)).body.c8y_PreviousMeasurements

describe('latest measurements', () => {
  it('feeds only the series the options select', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    expect((await measure(world, device, 0, { c8y_T: { T: { value: 1 } } })).status).toBe(201)
    expect(world.db.managedObjects.get(device)).not.toHaveProperty('c8y_LatestMeasurements')

    await enable(world, 'c8y_T.T', 'c8y_H.*', '*.*', 'c8y_G*.g', 'c8y_F', '*.x')
    await measure(world, device, 1, { c8y_T: { T: { value: 2, unit: 'C' }, A: { value: 3 } }, c8y_H: { h: { value: 4 }, s: { value: true } }, c8y_G1: { g: { value: 5 } }, c8y_F: { f: { value: 6 } }, c8y_X: { x: { value: 7 } } })
    expect(await latest(world, device)).toEqual({
      c8y_T: { T: { time: at(1), value: 2, unit: 'C' } },
      c8y_H: { h: { time: at(1), value: 4, unit: null } },
    })

    await enable(world, '*')
    await measure(world, device, 2, { c8y_G1: { g: { value: 8 } } })
    expect((await latest(world, device)).c8y_G1).toEqual({ g: { time: at(2), value: 8, unit: null } })
  })

  it('merges over the previous entry: the last to arrive wins, a missing unit keeps the unit', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.*')
    await measure(world, device, 5, { c8y_T: { T: { value: 1, unit: 'C', quality: 'good' } } })
    await measure(world, device, 1, { c8y_T: { T: { value: 2, unit: '' } } })
    expect((await latest(world, device)).c8y_T.T).toEqual({ time: at(1), value: 2, unit: 'C', quality: 'good' })
    await measure(world, device, 2, { c8y_T: { T: { value: 3, unit: null, quality: null } } })
    expect((await latest(world, device)).c8y_T.T).toEqual({ time: at(2), value: 3, unit: 'C', quality: null })
  })

  it('keeps the measurement\'s time over a `time` field of the series', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 5, { c8y_T: { T: { value: 1, time: '2020-01-01T00:00:00.000Z' } } })
    expect((await latest(world, device)).c8y_T.T).toEqual({ time: at(5), value: 1, unit: null })
  })

  it('shows it only in GET answers, not in the answers of PUT and POST', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 1 } } })
    for (const body of [{ name: 'Pump 2' }, {}]) {
      const updated = await call(world, 'PUT', `/inventory/managedObjects/${device}?withLatestValues=true`, body)
      expect(updated.status).toBe(200)
      expect(updated.body).not.toHaveProperty('c8y_LatestMeasurements')
    }
    const created = await call(world, 'POST', '/inventory/managedObjects?withLatestValues=true', { name: 'Pump', c8y_LatestMeasurements: { c8y_T: { T: { value: 1 } } } })
    expect(created.status).toBe(201)
    expect(created.body).not.toHaveProperty('c8y_LatestMeasurements')
    expect((await latest(world, device)).c8y_T.T.value).toBe(1)
  })

  it('takes the newest measurement of a collection, the later one on equal times', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    const collection = async (items: Array<[number, number]>) => {
      const res = await call(world, 'POST', '/measurement/measurements', { measurements: items.map(([minute, value]) => ({ source: { id: device }, type: 't', time: at(minute), c8y_T: { T: { value } } })) }, { 'content-type': 'application/vnd.com.nsn.cumulocity.measurementcollection+json' })
      expect(res.status).toBe(201)
      return (await latest(world, device)).c8y_T.T.value
    }
    expect(await collection([[30, 1], [10, 2]])).toBe(1)
    expect(await collection([[7, 3], [7, 4]])).toBe(4)
  })

  it('keeps the availability written with the same measurement', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump', c8y_RequiredAvailability: { responseInterval: 10 } })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 1 } } })
    const stored = world.db.managedObjects.get(device)!
    expect(stored.c8y_LatestMeasurements).toEqual({ c8y_T: { T: { time: at(0), value: 1, unit: null } } })
    expect(stored.c8y_Availability).toMatchObject({ status: 'AVAILABLE' })
  })

  it('does not feed from seeded or generated measurements; a seeded fragment is stored as given', async () => {
    const world = createWorld()
    await enable(world, '*')
    const device = world.device({ name: 'Pump', c8y_LatestMeasurements: { c8y_S: { s: { time: at(0), value: 1, unit: null } } } })
    world.seed({ measurements: [{ source: device, type: 't', time: at(1), c8y_T: { T: { value: 2 } } }] })
    world.seed({ measurementGenerators: [{ source: device, type: 't', from: at(0), interval: '1m', series: [{ fragment: 'c8y_G', series: 'g', value: 1 }] }] })
    expect(await latest(world, device)).toEqual({ c8y_S: { s: { time: at(0), value: 1, unit: null } } })
    // hidden without the parameter, kept in the store
    expect((await call(world, 'GET', `/inventory/managedObjects/${device}`)).body).not.toHaveProperty('c8y_LatestMeasurements')
    expect(world.db.managedObjects.get(device)?.c8y_LatestMeasurements).toBeDefined()
  })

  it('drops a fragment the client sends', async () => {
    const world = createWorld()
    const created = await call(world, 'POST', '/inventory/managedObjects', { name: 'Pump', c8y_LatestMeasurements: { c8y_T: { T: { value: 1 } } } })
    expect(world.db.managedObjects.get(created.body.id)).not.toHaveProperty('c8y_LatestMeasurements')
    await enable(world, 'c8y_T.T')
    await measure(world, created.body.id, 0, { c8y_T: { T: { value: 2 } } })
    for (const value of [{ mine: {} }, null]) {
      expect((await call(world, 'PUT', `/inventory/managedObjects/${created.body.id}`, { c8y_LatestMeasurements: value })).status).toBe(200)
      expect((await latest(world, created.body.id)).c8y_T.T.value).toBe(2)
    }
  })

  it('rolls back with a TRANSIENT or CEP measurement', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 1 } } })
    const before = world.snapshot()
    for (const mode of ['TRANSIENT', 'CEP']) {
      expect((await measure(world, device, 1, { c8y_T: { T: { value: 2 } } }, { 'X-Cumulocity-Processing-Mode': mode })).status).toBe(201)
    }
    expect({ ...world.snapshot(), nextId: before.nextId }).toEqual(before)
    expect((await latest(world, device)).c8y_T.T.value).toBe(1)
  })

  it('feeds on a fork without touching the base, and survives snapshot and restore', async () => {
    const base = createWorld()
    const device = base.device({ name: 'Pump' })
    await enable(base, 'c8y_T.T')
    await measure(base, device, 0, { c8y_T: { T: { value: 1 } } })
    const fork = base.fork()
    await measure(fork, device, 1, { c8y_T: { T: { value: 2 } } })
    expect((await latest(fork, device)).c8y_T.T.value).toBe(2)
    expect((await latest(base, device)).c8y_T.T.value).toBe(1)
    const [updated] = fork.diff().tenants[fork.tenant]!.managedObjects.updated
    expect(updated!.before.c8y_LatestMeasurements).toEqual({ c8y_T: { T: { time: at(0), value: 1, unit: null } } })
    expect(updated!.after.c8y_LatestMeasurements).toEqual({ c8y_T: { T: { time: at(1), value: 2, unit: null } } })

    const restored = createWorld()
    restored.restore(fork.snapshot())
    expect((await latest(restored, device)).c8y_T.T).toEqual({ time: at(1), value: 2, unit: null })
  })
})

describe('previous measurements', () => {
  it('keeps the entry latest had before, for the selected series only', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 5, { c8y_T: { T: { value: 1, unit: 'C' }, A: { value: 1 } } })
    expect(await previous(world, device)).toEqual({ c8y_T: {} })
    await measure(world, device, 1, { c8y_T: { T: { value: 2 }, A: { value: 2 } } })
    expect(await previous(world, device)).toEqual({ c8y_T: { T: { time: at(5), value: 1, unit: 'C' } } })
    await measure(world, device, 2, { c8y_T: { T: { value: 3 } } })
    expect(await previous(world, device)).toEqual({ c8y_T: { T: { time: at(1), value: 2, unit: 'C' } } })
    expect((await call(world, 'GET', `/inventory/managedObjects/${device}`)).body).not.toHaveProperty('c8y_PreviousMeasurements')
  })

  it('takes the entry from before a collection, not one of the collection', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 0 } } })
    const items = [[30, 1], [10, 2]].map(([minute, value]) => ({ source: { id: device }, type: 't', time: at(minute!), c8y_T: { T: { value } } }))
    expect((await call(world, 'POST', '/measurement/measurements', { measurements: items }, { 'content-type': 'application/vnd.com.nsn.cumulocity.measurementcollection+json' })).status).toBe(201)
    expect(await previous(world, device)).toEqual({ c8y_T: { T: { time: at(0), value: 0, unit: null } } })
    expect((await latest(world, device)).c8y_T.T.value).toBe(1)
  })

  it('is not found by has()', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 0 } } })
    await measure(world, device, 1, { c8y_T: { T: { value: 1 } } })
    for (const fragment of ['c8y_PreviousMeasurements', 'c8y_PreviousMeasurements.c8y_T', 'c8y_LatestMeasurements']) {
      const found = await call(world, 'GET', `/inventory/managedObjects?${new URLSearchParams({ query: `$filter=(has(${fragment}))` })}`)
      expect(found.body.managedObjects.length, fragment).toBe(fragment === 'c8y_LatestMeasurements' ? 1 : 0)
    }
  })

  it('is not found by fragmentType, but by a filter on its values', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 0 } } })
    await measure(world, device, 1, { c8y_T: { T: { value: 1 } } })
    const ids = async (query: string) => (await call(world, 'GET', `/inventory/managedObjects?${query}`)).body.managedObjects.map((mo: { id: string }) => mo.id)
    expect(await ids('fragmentType=c8y_PreviousMeasurements')).toEqual([])
    expect(await ids('fragmentType=c8y_LatestMeasurements')).toEqual([device])
    expect(await ids(new URLSearchParams({ query: '$filter=(c8y_PreviousMeasurements.c8y_T.T.value eq 0)' }).toString())).toEqual([device])
  })

  it('ignores the option measurement.series.previousvalue.enabled', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 1 } } })
    await call(world, 'POST', '/tenant/options', { category: 'configuration', key: 'measurement.series.previousvalue.enabled', value: 'false' })
    await measure(world, device, 1, { c8y_T: { T: { value: 2 } } })
    expect((await previous(world, device)).c8y_T.T.value).toBe(1)
  })

  it('drops a fragment the client sends', async () => {
    const world = createWorld()
    const created = await call(world, 'POST', '/inventory/managedObjects', { name: 'Pump', c8y_PreviousMeasurements: { c8y_T: { T: { value: 1 } } } })
    expect(world.db.managedObjects.get(created.body.id)).not.toHaveProperty('c8y_PreviousMeasurements')
    expect((await call(world, 'PUT', `/inventory/managedObjects/${created.body.id}`, { c8y_PreviousMeasurements: { mine: {} } })).status).toBe(200)
    expect(world.db.managedObjects.get(created.body.id)).not.toHaveProperty('c8y_PreviousMeasurements')
  })

  it('rolls back with a TRANSIENT measurement', async () => {
    const world = createWorld()
    const device = world.device({ name: 'Pump' })
    await enable(world, 'c8y_T.T')
    await measure(world, device, 0, { c8y_T: { T: { value: 1 } } })
    const before = world.snapshot()
    await measure(world, device, 1, { c8y_T: { T: { value: 2 } } }, { 'X-Cumulocity-Processing-Mode': 'TRANSIENT' })
    expect({ ...world.snapshot(), nextId: before.nextId }).toEqual(before)
    expect(await previous(world, device)).toEqual({ c8y_T: {} })
  })

  it('feeds on a fork without touching the base, and survives snapshot and restore', async () => {
    const base = createWorld()
    const device = base.device({ name: 'Pump' })
    await enable(base, 'c8y_T.T')
    await measure(base, device, 0, { c8y_T: { T: { value: 1 } } })
    const fork = base.fork()
    await measure(fork, device, 1, { c8y_T: { T: { value: 2 } } })
    expect(await previous(fork, device)).toEqual({ c8y_T: { T: { time: at(0), value: 1, unit: null } } })
    expect(await previous(base, device)).toEqual({ c8y_T: {} })
    const restored = createWorld()
    restored.restore(fork.snapshot())
    expect(await previous(restored, device)).toEqual({ c8y_T: { T: { time: at(0), value: 1, unit: null } } })
  })
})
