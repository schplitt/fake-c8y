// Inventory hierarchy details, series of a device, and the count endpoints.
// Verified against a real tenant through the REST API.
import { expect } from 'vitest'
import type { Client } from '@c8y/client'
import type { ContractScenario } from '../helpers'
import { eventually, time } from '../helpers'

type Json = Record<string, any>

async function api(client: Client, method: string, path: string, body?: unknown): Promise<{ status: number, body: any }> {
  const res = await client.core.fetch(path, { method, headers: { 'content-type': 'application/json', 'accept': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : undefined }
}

async function getJson(client: Client, path: string): Promise<Json> {
  const { status, body } = await api(client, 'GET', path)
  expect(status, path).toBe(200)
  return body
}

const UNKNOWN_ID = '99999999999'
const MO = '/inventory/managedObjects'

const ids = (fragment: Json): string[] => fragment.references.map((reference: Json) => reference.managedObject.id)

export const inventoryDetailsScenarios: ContractScenario[] = [
  {
    name: 'inventory: child reference by id, and removing several children at once',
    verifies: ['child-reference-by-id', 'delete-children-all-or-nothing'],
    async run({ client, unique }) {
      const { data: parent } = await client.inventory.create({ name: `parent-${unique}` })
      const { data: child } = await client.inventory.create({ name: `child-${unique}`, type: `ct-${unique}` })
      const { data: other } = await client.inventory.create({ name: `other-${unique}` })
      const { data: grandchild } = await client.inventory.create({ name: `grandchild-${unique}` })
      await client.inventory.childAssetsAdd(child.id, parent.id)
      await client.inventory.childAssetsAdd(other.id, parent.id)
      await client.inventory.childDevicesAdd(grandchild.id, child.id)

      const reference = await getJson(client, `${MO}/${parent.id}/childAssets/${child.id}`)
      expect(reference.self).toMatch(new RegExp(`/inventory/managedObjects/${parent.id}/childAssets/${child.id}$`))
      expect(reference.managedObject).toMatchObject({ id: child.id, name: `child-${unique}`, type: `ct-${unique}` })
      // the child's own children come without names
      expect(reference.managedObject.childDevices.references.map((item: Json) => item.managedObject)).toEqual([{ self: expect.any(String), id: grandchild.id }])

      const notChild = await api(client, 'GET', `${MO}/${parent.id}/childDevices/${child.id}`)
      expect(notChild.status).toBe(422)
      expect(notChild.body).toMatchObject({ error: 'inventory/Invalid Data', message: `managedObject with id: ${child.id} is not a child of parent with id: ${parent.id}` })
      const unknownChild = await api(client, 'GET', `${MO}/${parent.id}/childAssets/${UNKNOWN_ID}`)
      expect(unknownChild.status).toBe(404)
      expect(unknownChild.body.message).toContain(`No managedObject for id '${UNKNOWN_ID}'`)
      const unknownParent = await api(client, 'GET', `${MO}/${UNKNOWN_ID}/childAssets/${child.id}`)
      expect(unknownParent.status).toBe(404)
      expect(unknownParent.body.message).toContain(`No managedObject for id '${UNKNOWN_ID}'`)

      // removing several: all or nothing, an empty list is a server error
      const references = (...children: string[]) => ({ references: children.map((id) => ({ managedObject: { id } })) })
      const stray = await api(client, 'DELETE', `${MO}/${parent.id}/childAssets`, references(child.id, grandchild.id))
      expect(stray.status).toBe(422)
      expect(stray.body.message).toBe(`managedObject with id: ${grandchild.id}, is not a child of object with id: ${parent.id} : Parent child relationship validation failed`)
      expect(ids((await getJson(client, `${MO}/${parent.id}`)).childAssets).sort()).toEqual([child.id, other.id].sort())
      expect((await api(client, 'DELETE', `${MO}/${parent.id}/childAssets`, references())).status).toBe(500)
      expect((await api(client, 'DELETE', `${MO}/${UNKNOWN_ID}/childAssets`, references(child.id))).status).toBe(404)
      expect((await api(client, 'DELETE', `${MO}/${parent.id}/childAssets`, references(child.id, other.id))).status).toBe(204)
      expect(ids((await getJson(client, `${MO}/${parent.id}`)).childAssets)).toEqual([])
      expect((await api(client, 'DELETE', `${MO}/${child.id}/childDevices`, references(grandchild.id))).status).toBe(204)
      expect((await api(client, 'DELETE', `${MO}/${child.id}/childAdditions`, references(grandchild.id))).status).toBe(422)
      for (const kind of ['childDevices', 'childAdditions']) {
        expect((await api(client, 'GET', `${MO}/${parent.id}/${kind}/${child.id}`)).status).toBe(422)
      }
    },
  },
  {
    name: 'inventory: withParents lists all ancestors, withGroups the direct groups, withChildrenCount',
    verifies: ['parents-only-with-parameter', 'with-parents-ancestors', 'with-groups-direct', 'with-children-count'],
    async run({ client, unique }) {
      const { data: root } = await client.inventory.create({ name: `root-${unique}`, type: 'c8y_DeviceGroup', c8y_IsDeviceGroup: {} } as any)
      const { data: group } = await client.inventory.create({ name: `group-${unique}`, type: 'c8y_DeviceSubgroup', c8y_IsDeviceGroup: {} } as any)
      const { data: asset } = await client.inventory.create({ name: `asset-${unique}`, type: `plain-${unique}` })
      const { data: gateway } = await client.inventory.create({ name: `gateway-${unique}`, type: `gw-${unique}`, c8y_IsDevice: {}, c8y_Extra: { a: 1 } } as any)
      const { data: sensor } = await client.inventory.create({ name: `sensor-${unique}`, c8y_IsDevice: {} } as any)
      await client.inventory.childAssetsAdd(group.id, root.id)
      await client.inventory.childAssetsAdd(gateway.id, group.id)
      await client.inventory.childAssetsAdd(gateway.id, asset.id)
      await client.inventory.childDevicesAdd(sensor.id, gateway.id)

      // all ancestors over every kind of link, each under the kind of the link below it
      const sensorDetail = await getJson(client, `${MO}/${sensor.id}?withParents=true`)
      expect(ids(sensorDetail.deviceParents)).toEqual([gateway.id])
      // the order of ancestors is not stable on the platform (two runs gave both orders)
      expect(ids(sensorDetail.assetParents).filter((id) => id !== asset.id).sort()).toEqual([root.id, group.id].sort())
      expect(ids(sensorDetail.assetParents).sort()).toEqual([root.id, group.id, asset.id].sort())
      expect(ids(sensorDetail.additionParents)).toEqual([])
      // parent references have no self link, and the parents only their basic fields
      expect(sensorDetail.deviceParents).toEqual({ references: [expect.any(Object)] })
      const listedGateway = sensorDetail.deviceParents.references[0].managedObject
      expect(Object.keys(listedGateway)).toEqual(['self', 'id', 'type', 'name', 'childDevices', 'childAssets', 'childAdditions', 'deviceParents', 'assetParents', 'additionParents'])
      expect(listedGateway).toMatchObject({ id: gateway.id, type: `gw-${unique}`, name: `gateway-${unique}`, childDevices: { references: [] }, deviceParents: { references: [] } })
      expect(Object.keys(sensorDetail).slice(0, 12)).toEqual(['self', 'id', 'type', 'name', 'lastUpdated', 'creationTime', 'owner', 'childDevices', 'childAssets', 'childAdditions', 'deviceParents', 'assetParents', 'additionParents'].filter((key) => key !== 'type'))

      // the list answers the same; withGroups adds the direct group parents (no type), not plain assets or ancestors
      const [listed] = (await getJson(client, `${MO}?ids=${sensor.id}&withParents=true`)).managedObjects
      expect(ids(listed.assetParents).sort()).toEqual([root.id, group.id, asset.id].sort())
      const [grouped] = (await getJson(client, `${MO}?ids=${gateway.id}&withGroups=true`)).managedObjects
      expect(ids(grouped.assetParents)).toEqual([group.id])
      expect(Object.keys(grouped.assetParents.references[0].managedObject)).toEqual(['self', 'id', 'name', 'childDevices', 'childAssets', 'childAdditions', 'deviceParents', 'assetParents', 'additionParents'])
      expect(ids(grouped.deviceParents)).toEqual([])
      const [sensorGroups] = (await getJson(client, `${MO}?ids=${sensor.id}&withGroups=true`)).managedObjects
      expect(ids(sensorGroups.assetParents)).toEqual([])
      // a group is a parent with a group type; the c8y_IsDeviceGroup fragment does not count
      const { data: typed } = await client.inventory.create({ name: `typed-${unique}`, type: 'c8y_DeviceGroup' } as any)
      const { data: flagged } = await client.inventory.create({ name: `flagged-${unique}`, type: `farm-${unique}`, c8y_IsDeviceGroup: {} } as any)
      const { data: leaf } = await client.inventory.create({ name: `leaf-${unique}` })
      for (const parent of [typed, flagged, group]) {
        await client.inventory.childAssetsAdd(leaf.id, parent.id)
      }
      const [leafGroups] = (await getJson(client, `${MO}?ids=${leaf.id}&withGroups=true`)).managedObjects
      expect(ids(leafGroups.assetParents).sort()).toEqual([typed.id, group.id].sort())
      // both: the ancestors (in no stable order, seen both ways), then the groups again
      const [both] = (await getJson(client, `${MO}?ids=${gateway.id}&withGroups=true&withParents=true`)).managedObjects
      const bothIds = ids(both.assetParents).filter((id) => id !== asset.id)
      expect(bothIds.slice(0, 2).sort()).toEqual([root.id, group.id].sort())
      expect(bothIds.slice(2)).toEqual([group.id])

      // withChildrenCount: a count for non-empty collections, also without the references
      const counted = await getJson(client, `${MO}/${gateway.id}?withChildrenCount=true&withChildren=false`)
      expect(counted.childDevices).toEqual({ self: expect.any(String), references: [], count: 1 })
      expect(counted.childAssets).not.toHaveProperty('count')
      expect((await getJson(client, `${MO}/${gateway.id}`)).childDevices).not.toHaveProperty('count')
      const [listedCount] = (await getJson(client, `${MO}?ids=${root.id}&withChildrenCount=true`)).managedObjects
      expect(listedCount.childAssets.count).toBe(1)
      const children = await getJson(client, `${MO}/${group.id}/childAssets?withChildrenCount=true`)
      expect(children.references[0].managedObject.childDevices.count).toBe(1)
    },
  },
  {
    name: 'inventory: supported series and measurements of a device, availability',
    verifies: ['supported-series-numeric', 'supported-series-after-delete', 'availability-not-in-cache'],
    async run({ client, unique }) {
      const { data: device } = await client.inventory.create({ name: `series-${unique}`, c8y_IsDevice: {} } as any)
      const { data: empty } = await client.inventory.create({ name: `empty-${unique}`, c8y_IsDevice: {} } as any)
      const source = { id: device.id }
      const { data: first } = await client.measurement.create({ source, type: 'c8y_T', time: time(1), c8y_Temperature: { T: { value: 20, unit: 'C' } }, c8y_Humidity: { h: { value: 50 }, b: { value: 1 } } } as any)
      await client.measurement.create({ source, type: 'c8y_T', time: time(2), c8y_Temperature: { T: { value: 21, unit: 'C' }, A: { value: 3 } }, c8y_NoValue: { x: { unit: 'C' } }, c8y_Plain: 5 } as any)

      // only numeric `value` entries are series; the platform's order is unspecified
      await eventually(async () => {
        const { c8y_SupportedSeries: series } = await getJson(client, `${MO}/${device.id}/supportedSeries`)
        expect([...series].sort()).toEqual(['c8y_Humidity.b', 'c8y_Humidity.h', 'c8y_Temperature.A', 'c8y_Temperature.T'])
      })
      const { c8y_SupportedMeasurements: measurements } = await getJson(client, `${MO}/${device.id}/supportedMeasurements`)
      expect([...measurements].sort()).toEqual(['c8y_Humidity', 'c8y_Temperature'])
      // a series goes with the last of its measurements (the platform takes a few seconds)
      expect((await api(client, 'DELETE', `/measurement/measurements/${first.id}`)).status).toBe(204)
      await eventually(async () => {
        const { c8y_SupportedSeries: series } = await getJson(client, `${MO}/${device.id}/supportedSeries`)
        expect([...series].sort()).toEqual(['c8y_Temperature.A', 'c8y_Temperature.T'])
      }, 20000)
      expect((await getJson(client, `${MO}/${device.id}/supportedMeasurements`)).c8y_SupportedMeasurements).toEqual(['c8y_Temperature'])
      expect(await getJson(client, `${MO}/${empty.id}/supportedSeries`)).toEqual({ c8y_SupportedSeries: [] })
      expect(await getJson(client, `${MO}/${empty.id}/supportedMeasurements`)).toEqual({ c8y_SupportedMeasurements: [] })
      for (const kind of ['supportedSeries', 'supportedMeasurements']) {
        const unknown = await api(client, 'GET', `${MO}/${UNKNOWN_ID}/${kind}`)
        expect(unknown.status).toBe(404)
        expect(unknown.body).toMatchObject({ error: 'inventory/Not Found', message: `Finding device data from database failed : No managedObject for id '${UNKNOWN_ID}'!` })
      }

      // availability comes from a cache that REST data does not fill
      for (const id of [device.id, UNKNOWN_ID]) {
        const availability = await api(client, 'GET', `${MO}/${id}/availability`)
        expect(availability.status).toBe(404)
        expect(availability.body).toMatchObject({ error: 'availability/Not Found', message: `Availability for device with id ${id} not found in cache` })
      }

      // without a `measurement.series.latestvalue` option nothing is stored
      expect(await getJson(client, `${MO}/${device.id}?withLatestValues=true`)).not.toHaveProperty('c8y_LatestMeasurements')
      const [listed] = (await getJson(client, `${MO}?ids=${device.id}&withLatestValues=true`)).managedObjects
      expect(listed).not.toHaveProperty('c8y_LatestMeasurements')
    },
  },
  {
    name: 'inventory: latest measurements from the measurement.series.latestvalue options',
    verifies: ['latest-values', 'latest-values-entry'],
    async run({ client, unique }) {
      const category = 'measurement.series.latestvalue'
      const keys = ['c8y_Temperature.T', 'c8y_Humidity.*', '*', '*.*', 'c8y_Glob*.g', 'c8y_Other']
      const option = (key: string, value: string) => api(client, 'PUT', `/tenant/options/${category}/${encodeURIComponent(key)}`, { value })
      try {
        // a fragment the client sends is dropped, on create and update
        const created = await api(client, 'POST', MO, { name: `latest-${unique}`, c8y_LatestMeasurements: { c8y_Mine: { x: { value: 1 } } } })
        expect(created.status).toBe(201)
        expect(created.body).not.toHaveProperty('c8y_LatestMeasurements')
        const id = created.body.id as string
        const latest = async (query = 'withLatestValues=true') => (await getJson(client, `${MO}/${id}?${query}`)).c8y_LatestMeasurements
        expect(await latest()).toBeUndefined()

        // the key selects the series: `<fragment>.<series>` or `<fragment>.*`;
        // any value turns it on, also an empty one
        expect((await option('c8y_Temperature.T', 'true')).status).toBe(200)
        expect((await option('c8y_Humidity.*', '')).status).toBe(200)
        // no other wildcard, and not a fragment alone
        for (const key of ['*.*', 'c8y_Glob*.g', 'c8y_Other']) {
          expect((await option(key, 'true')).status).toBe(200)
        }
        const measure = (minute: number, fragments: Json, headers: Record<string, string> = {}) => client.core.fetch('/measurement/measurements', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'accept': 'application/json', ...headers },
          body: JSON.stringify({ source: { id }, type: `latest-${unique}`, time: time(minute), ...fragments }),
        })
        const { lastUpdated } = await getJson(client, `${MO}/${id}`)
        expect((await measure(5, {
          c8y_Temperature: { T: { value: 20, unit: 'C' }, A: { value: 3 } },
          // only numeric values; other fields of the series come along
          c8y_Humidity: { h: { value: 50, quality: 'good' }, flag: { value: true }, none: { unit: 'x' } },
          c8y_Glob1: { g: { value: 1 } },
          c8y_Other: { o: { value: 1 } },
        })).status).toBe(201)
        // at once, with the measurement's time and `unit: null` without one
        expect(await latest()).toEqual({
          c8y_Temperature: { T: { time: time(5), value: 20, unit: 'C' } },
          c8y_Humidity: { h: { time: time(5), value: 50, unit: null, quality: 'good' } },
        })
        // the device's lastUpdated stays, the fragment is stored on it
        expect((await getJson(client, `${MO}/${id}`)).lastUpdated).toBe(lastUpdated)
        // a `time` field of the series does not replace the measurement's time
        await measure(5, { c8y_Humidity: { t: { value: 1, time: '2020-01-01T00:00:00.000Z' } } })
        expect((await latest()).c8y_Humidity.t).toEqual({ time: time(5), value: 1, unit: null })
        const filtered = await getJson(client, `${MO}?${new URLSearchParams({ query: `$filter=(has(c8y_LatestMeasurements) and name eq 'latest-${unique}')` })}`)
        expect(filtered.managedObjects.map((mo: Json) => mo.id)).toEqual([id])

        // `*` alone selects every series
        expect((await option('*', 'true')).status).toBe(200)
        await measure(6, { c8y_Glob1: { g: { value: 2 } }, c8y_Other: { o: { value: 2 } } })
        expect(await latest()).toMatchObject({ c8y_Glob1: { g: { time: time(6), value: 2, unit: null } }, c8y_Other: { o: { time: time(6), value: 2, unit: null } } })
        await api(client, 'DELETE', `/tenant/options/${category}/*`)

        // shown only with withLatestValues=true (any case), in the list too
        expect(await latest('')).toBeUndefined()
        expect(await latest('withLatestValues=TRUE')).toBeDefined()
        for (const query of ['withLatestValues=false', 'withLatestValues=1']) {
          expect(await latest(query)).toBeUndefined()
        }
        const [listed] = (await getJson(client, `${MO}?ids=${id}&withLatestValues=true`)).managedObjects
        expect(listed.c8y_LatestMeasurements.c8y_Temperature.T.value).toBe(20)
        const [plain] = (await getJson(client, `${MO}?ids=${id}`)).managedObjects
        expect(plain).not.toHaveProperty('c8y_LatestMeasurements')

        // the last to arrive wins, also an older one; no or an empty unit keeps the unit
        await measure(1, { c8y_Temperature: { T: { value: 10 } } })
        expect((await latest()).c8y_Temperature.T).toEqual({ time: time(1), value: 10, unit: 'C' })
        await measure(2, { c8y_Temperature: { T: { value: 11, unit: '' } } })
        expect((await latest()).c8y_Temperature.T).toEqual({ time: time(2), value: 11, unit: 'C' })
        await measure(3, { c8y_Temperature: { T: { value: 12, unit: 'K' } } })
        expect((await latest()).c8y_Temperature.T).toEqual({ time: time(3), value: 12, unit: 'K' })

        // in one collection the newest wins, the later one on equal times
        const collection = async (items: Array<[number, number]>) => {
          const res = await client.core.fetch('/measurement/measurements', {
            method: 'POST',
            headers: { 'content-type': 'application/vnd.com.nsn.cumulocity.measurementcollection+json', 'accept': 'application/json' },
            body: JSON.stringify({ measurements: items.map(([minute, value]) => ({ source: { id }, type: `latest-${unique}`, time: time(minute), c8y_Humidity: { h: { value } } })) }),
          })
          expect(res.status).toBe(201)
          return (await latest()).c8y_Humidity.h
        }
        expect(await collection([[30, 1], [10, 2]])).toEqual({ time: time(30), value: 1, unit: null, quality: 'good' })
        expect(await collection([[9, 3], [20, 4]])).toEqual({ time: time(20), value: 4, unit: null, quality: 'good' })
        expect(await collection([[7, 5], [7, 6]])).toEqual({ time: time(7), value: 6, unit: null, quality: 'good' })

        // TRANSIENT and CEP store nothing, QUIESCENT does
        for (const mode of ['TRANSIENT', 'CEP']) {
          expect((await measure(40, { c8y_Temperature: { T: { value: 99 } } }, { 'X-Cumulocity-Processing-Mode': mode })).status).toBe(201)
          expect((await latest()).c8y_Temperature.T.value).toBe(12)
        }
        expect((await measure(41, { c8y_Temperature: { T: { value: 13 } } }, { 'X-Cumulocity-Processing-Mode': 'QUIESCENT' })).status).toBe(201)
        expect((await latest()).c8y_Temperature.T.value).toBe(13)

        // a client update neither replaces nor removes it
        for (const value of [{ c8y_Mine: { x: { value: 1 } } }, null]) {
          const updated = await api(client, 'PUT', `${MO}/${id}`, { c8y_LatestMeasurements: value })
          expect(updated.status).toBe(200)
          expect(updated.body).not.toHaveProperty('c8y_LatestMeasurements')
          expect(Object.keys(await latest()).sort()).toEqual(['c8y_Glob1', 'c8y_Humidity', 'c8y_Other', 'c8y_Temperature'])
        }
        // the answer of an update never shows it, also with withLatestValues=true
        const renamed = await api(client, 'PUT', `${MO}/${id}?withLatestValues=true`, { name: `latest-${unique}` })
        expect(renamed.status).toBe(200)
        expect(renamed.body).not.toHaveProperty('c8y_LatestMeasurements')

        // deleting the measurements keeps it
        const before = await latest()
        expect((await api(client, 'DELETE', `/measurement/measurements?source=${id}`)).status).toBe(204)
        await eventually(async () => {
          expect((await getJson(client, `/measurement/measurements?source=${id}`)).measurements).toEqual([])
        }, 20000)
        expect(await latest()).toEqual(before)

        // an option change applies at once
        await api(client, 'DELETE', `/tenant/options/${category}/c8y_Temperature.T`)
        await measure(50, { c8y_Temperature: { T: { value: 14 } } })
        expect((await latest()).c8y_Temperature.T.value).toBe(13)
      } finally {
        for (const key of keys) {
          await client.core.fetch(`/tenant/options/${category}/${encodeURIComponent(key)}`, { method: 'DELETE' }).catch(() => {})
        }
      }
    },
  },
  {
    name: 'inventory: previous measurements next to the latest ones',
    verifies: ['previous-values'],
    async run({ client, unique }) {
      const category = 'measurement.series.latestvalue'
      const enabled = '/tenant/options/configuration/measurement.series.previousvalue.enabled'
      const original = await api(client, 'GET', enabled)
      try {
        await api(client, 'DELETE', enabled)
        expect((await api(client, 'PUT', `/tenant/options/${category}/c8y_Prev.*`, { value: 'true' })).status).toBe(200)
        // a fragment the client sends is dropped, on create and update
        const created = await api(client, 'POST', MO, { name: `previous-${unique}`, c8y_PreviousMeasurements: { c8y_Mine: { x: { value: 1 } } } })
        expect(created.status).toBe(201)
        expect(created.body).not.toHaveProperty('c8y_PreviousMeasurements')
        const id = created.body.id as string
        const previous = async (query = 'withLatestValues=true') => (await getJson(client, `${MO}/${id}?${query}`)).c8y_PreviousMeasurements
        expect(await previous()).toBeUndefined()
        // the platform now and then stores the entries a moment after the request answers
        const settles = async (check: (entries: Json) => void) => eventually(async () => check(await previous()), 10000)
        const measure = async (minute: number, fragments: Json, headers: Record<string, string> = {}) => {
          const res = await client.core.fetch('/measurement/measurements', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'accept': 'application/json', ...headers },
            body: JSON.stringify({ source: { id }, type: `previous-${unique}`, time: time(minute), ...fragments }),
          })
          expect(res.status).toBe(201)
        }

        // after one point an empty fragment, after the second the entry latest
        // had; only for the series the latest-value options select
        await measure(5, { c8y_Prev: { T: { value: 1, unit: 'C', quality: 'good' } }, c8y_NotSelected: { x: { value: 1 } } })
        await settles((entries) => expect(entries).toEqual({ c8y_Prev: {} }))
        await measure(6, { c8y_Prev: { T: { value: 2 }, U: { value: 100, unit: 'V' } }, c8y_NotSelected: { x: { value: 2 } } })
        await settles((entries) => expect(entries).toEqual({ c8y_Prev: { T: { time: time(5), value: 1, unit: 'C', quality: 'good' } } }))
        // a third point shifts it, also an older one (the last to arrive wins)
        await measure(7, { c8y_Prev: { T: { value: 3, time: '2020-01-01T00:00:00.000Z' } } })
        await settles((entries) => expect(entries).toEqual({ c8y_Prev: { T: { time: time(6), value: 2, unit: 'C', quality: 'good' } } }))
        await measure(1, { c8y_Prev: { T: { value: 4, unit: 'K', extra: 'e' } } })
        await settles((entries) => expect(entries).toEqual({ c8y_Prev: { T: { time: time(7), value: 3, unit: 'C', quality: 'good' } } }))
        await measure(2, { c8y_Prev: { U: { value: 101 } } })
        await settles((entries) => expect(entries).toEqual({
          c8y_Prev: { T: { time: time(7), value: 3, unit: 'C', quality: 'good' }, U: { time: time(6), value: 100, unit: 'V' } },
        }))
        await measure(3, { c8y_Prev: { T: { value: 5, unit: null } } })
        await settles((entries) => expect(entries.c8y_Prev.T).toEqual({ time: time(1), value: 4, unit: 'K', quality: 'good', extra: 'e' }))

        // shown only with withLatestValues=true, in the list too; has() does not find it
        expect(await previous('')).toBeUndefined()
        const [listed] = (await getJson(client, `${MO}?ids=${id}&withLatestValues=true`)).managedObjects
        expect(listed.c8y_PreviousMeasurements.c8y_Prev.T.value).toBe(4)
        const [plain] = (await getJson(client, `${MO}?ids=${id}`)).managedObjects
        expect(plain).not.toHaveProperty('c8y_PreviousMeasurements')
        for (const fragment of ['c8y_PreviousMeasurements', 'c8y_PreviousMeasurements.c8y_Prev']) {
          const found = await getJson(client, `${MO}?${new URLSearchParams({ query: `$filter=(has(${fragment}) and name eq 'previous-${unique}')` })}`)
          expect(found.managedObjects, fragment).toEqual([])
        }
        // fragmentType does not find it either; a filter on its values does
        expect((await getJson(client, `${MO}?fragmentType=c8y_PreviousMeasurements&ids=${id}`)).managedObjects).toEqual([])
        expect((await getJson(client, `${MO}?fragmentType=c8y_LatestMeasurements&ids=${id}`)).managedObjects.map((mo: Json) => mo.id)).toEqual([id])
        const byValue = await getJson(client, `${MO}?${new URLSearchParams({ query: `$filter=(c8y_PreviousMeasurements.c8y_Prev.T.value eq 4 and name eq 'previous-${unique}')` })}`)
        expect(byValue.managedObjects.map((mo: Json) => mo.id)).toEqual([id])

        // a collection replaces the entry from before the request, whatever its order
        const collection = async (items: Array<[number, number]>) => {
          const res = await client.core.fetch('/measurement/measurements', {
            method: 'POST',
            headers: { 'content-type': 'application/vnd.com.nsn.cumulocity.measurementcollection+json', 'accept': 'application/json' },
            body: JSON.stringify({ measurements: items.map(([minute, value]) => ({ source: { id }, type: `previous-${unique}`, time: time(minute), c8y_Prev: { T: { value } } })) }),
          })
          expect(res.status).toBe(201)
        }
        await collection([[30, 10], [10, 11]])
        await settles((entries) => expect(entries.c8y_Prev.T.value).toBe(5))
        await collection([[9, 12], [20, 13], [8, 14]])
        await settles((entries) => expect(entries.c8y_Prev.T.value).toBe(10))

        // TRANSIENT and CEP store nothing, QUIESCENT does
        for (const mode of ['TRANSIENT', 'CEP']) {
          await measure(40, { c8y_Prev: { T: { value: 99 } } }, { 'X-Cumulocity-Processing-Mode': mode })
          expect((await previous()).c8y_Prev.T.value).toBe(10)
        }
        await measure(41, { c8y_Prev: { T: { value: 15 } } }, { 'X-Cumulocity-Processing-Mode': 'QUIESCENT' })
        await settles((entries) => expect(entries.c8y_Prev.T.value).toBe(13))

        // a client update neither replaces nor removes it, and its answer never shows it
        const before = await previous()
        for (const value of [{ c8y_Mine: { x: { value: 1 } } }, null]) {
          const updated = await api(client, 'PUT', `${MO}/${id}?withLatestValues=true`, { c8y_PreviousMeasurements: value })
          expect(updated.status).toBe(200)
          expect(updated.body).not.toHaveProperty('c8y_PreviousMeasurements')
          expect(await previous()).toEqual(before)
        }

        // deleting the measurements keeps it
        expect((await api(client, 'DELETE', `/measurement/measurements?source=${id}`)).status).toBe(204)
        await eventually(async () => {
          expect((await getJson(client, `/measurement/measurements?source=${id}`)).measurements).toEqual([])
        }, 20000)
        expect(await previous()).toEqual(before)

        // a series no longer selected keeps its entry
        await api(client, 'DELETE', `/tenant/options/${category}/c8y_Prev.*`)
        await measure(50, { c8y_Prev: { T: { value: 16 } } })
        expect(await previous()).toEqual(before)

        // the option `configuration`/`measurement.series.previousvalue.enabled`
        // turns nothing off, also `false`
        expect((await api(client, 'PUT', `/tenant/options/${category}/c8y_Prev.*`, { value: 'true' })).status).toBe(200)
        expect((await api(client, 'PUT', enabled, { value: 'false' })).status).toBe(200)
        await measure(51, { c8y_Prev: { T: { value: 17 } } })
        // the entry from before, not the unselected point
        await settles((entries) => expect(entries.c8y_Prev.T.value).toBe(15))
      } finally {
        await client.core.fetch(`/tenant/options/${category}/${encodeURIComponent('c8y_Prev.*')}`, { method: 'DELETE' }).catch(() => {})
        if (original.status === 200) {
          await api(client, 'PUT', enabled, { value: original.body.value })
        } else {
          await api(client, 'DELETE', enabled)
        }
      }
    },
  },
  {
    name: 'inventory: previous measurements of a series new in a collection, and the count',
    verifies: ['previous-values'],
    async run({ client, unique }) {
      const category = 'measurement.series.latestvalue'
      await api(client, 'PUT', `/tenant/options/${category}/c8y_PrevNew.*`, { value: 'true' })
      try {
        const type = `previous-new-${unique}`
        const cases: Array<[Array<[number, number]>, number]> = [
          [[[5, 1], [3, 2]], 1],
          [[[3, 1], [5, 2]], 2],
          [[[3, 1], [5, 2], [4, 3]], 2],
        ]
        for (const [items, latest] of cases) {
          const id = (await api(client, 'POST', MO, { name: `previous-new-${unique}`, type })).body.id as string
          const res = await client.core.fetch('/measurement/measurements', {
            method: 'POST',
            headers: { 'content-type': 'application/vnd.com.nsn.cumulocity.measurementcollection+json', 'accept': 'application/json' },
            body: JSON.stringify({ measurements: items.map(([minute, value]) => ({ source: { id }, type, time: time(minute), c8y_PrevNew: { T: { value } } })) }),
          })
          expect(res.status).toBe(201)
          // the newest point is the latest; a series without an earlier entry gets none, also when it repeats
          // (the platform now and then stores the entries a moment after the request answers)
          await eventually(async () => {
            const mo = await getJson(client, `${MO}/${id}?withLatestValues=true`)
            expect(mo.c8y_LatestMeasurements.c8y_PrevNew.T).toEqual({ time: time(5), value: latest, unit: null })
            expect(mo.c8y_PreviousMeasurements).toEqual({ c8y_PrevNew: {} })
          }, 10000)
        }
        // the count does not find it by fragmentType either, like the list
        for (const [fragment, expected] of [['c8y_PreviousMeasurements', 0], ['c8y_LatestMeasurements', 3]] as const) {
          const count = await api(client, 'GET', `${MO}/count?fragmentType=${fragment}&type=${type}`)
          expect(count.status).toBe(200)
          expect(count.body, fragment).toBe(expected)
        }
      } finally {
        await client.core.fetch(`/tenant/options/${category}/${encodeURIComponent('c8y_PrevNew.*')}`, { method: 'DELETE' }).catch(() => {})
      }
    },
  },
  {
    name: 'inventory: not with a function, a parenthesized expression, or another not',
    verifies: ['query-not-operand'],
    async run({ client, unique }) {
      const type = `not-${unique}`
      await client.inventory.create({ name: `a-${unique}`, type, c8y_IsDevice: {}, c8y_Position: {} } as any)
      await client.inventory.create({ name: `b-${unique}`, type, c8y_IsDevice: {} } as any)
      await client.inventory.create({ name: `c-${unique}`, type } as any)
      const names = async (filter: string) => (await client.inventory.list({ query: `$filter=(type eq '${type}' and ${filter})`, pageSize: 100 })).data.map((mo) => mo.name).sort()

      expect(await names('has(c8y_IsDevice) and not has(c8y_Position)')).toEqual([`b-${unique}`])
      expect(await names('not has(c8y_Position) and has(c8y_IsDevice)')).toEqual([`b-${unique}`])
      expect(await names('(not has(c8y_Position) or has(c8y_Position))')).toEqual([`a-${unique}`, `b-${unique}`, `c-${unique}`])
      expect(await names('not not has(c8y_Position)')).toEqual([`a-${unique}`])
      expect(await names('not (has(c8y_Position) or not has(c8y_IsDevice))')).toEqual([`b-${unique}`])
      expect(await names(`not (name eq 'c-${unique}')`)).toEqual([`a-${unique}`, `b-${unique}`])
      for (const filter of [`not name eq 'c-${unique}'`, 'has(c8y_IsDevice) and not', 'NOT has(c8y_IsDevice)']) {
        const rejected = await api(client, 'GET', `${MO}?${new URLSearchParams({ query: `$filter=(${filter})` })}`)
        expect(rejected.status, filter).toBe(422)
        expect(rejected.body.error).toBe('inventory/Invalid Data')
      }
    },
  },
  {
    name: 'counts: alarms and managed objects; other collections have no count',
    verifies: ['alarm-count-severity-list', 'with-source-without-source-422', 'count-endpoints'],
    async run({ client, unique }) {
      const { data: parent } = await client.inventory.create({ name: `cp-${unique}`, type: `cnt-${unique}`, c8y_IsDevice: {} } as any)
      const { data: child } = await client.inventory.create({ name: `cc-${unique}`, type: `cnt-${unique}`, c8y_IsDevice: {} } as any)
      await client.inventory.create({ name: `cx-${unique}`, type: `cnt-${unique}` })
      await client.inventory.childDevicesAdd(child.id, parent.id)
      const alarm = (source: string, type: string, severity: string) => client.alarm.create({ source: { id: source }, type: `${type}-${unique}`, text: type, severity, time: time(1) } as any)
      await alarm(parent.id, 'a', 'MAJOR')
      await alarm(parent.id, 'b', 'MINOR')
      const { data: cleared } = await alarm(child.id, 'c', 'MAJOR')
      await client.alarm.update({ id: cleared.id, status: 'CLEARED' } as any)

      const count = async (params: Record<string, string>) => {
        const { status, body } = await api(client, 'GET', `/alarm/alarms/count?${new URLSearchParams(params)}`)
        expect(status, JSON.stringify(params)).toBe(200)
        expect(typeof body).toBe('number')
        return body as number
      }
      await eventually(async () => {
        expect(await count({ source: parent.id })).toBe(2)
      })
      expect(await count({ source: parent.id, withSourceDevices: 'true' })).toBe(3)
      expect(await count({ source: parent.id, withSourceDevices: 'true', resolved: 'false' })).toBe(2)
      expect(await count({ source: parent.id, withSourceDevices: 'true', status: 'ACTIVE,CLEARED' })).toBe(3)
      expect(await count({ source: parent.id, severity: 'MAJOR' })).toBe(1)
      expect(await count({ source: parent.id, type: `a-${unique},b-${unique}` })).toBe(2)
      expect(await count({ source: parent.id, dateFrom: '2099-01-01' })).toBe(0)
      expect(await count({ source: UNKNOWN_ID })).toBe(0)
      // a list of severities counts nothing (the alarm list accepts it)
      expect(await count({ source: parent.id, severity: 'MAJOR,MINOR' })).toBe(0)
      expect((await client.alarm.list({ source: parent.id, severity: 'MAJOR,MINOR' } as any)).data).toHaveLength(2)
      expect((await client.alarm.count({ source: parent.id } as any)).data).toBe(2)

      const unknownSource = await api(client, 'GET', `/alarm/alarms/count?source=${UNKNOWN_ID}&withSourceAssets=true`)
      expect(unknownSource.status).toBe(404)
      for (const path of ['/alarm/alarms/count?withSourceAssets=true', '/alarm/alarms?withSourceDevices=true', '/event/events?withSourceChildren=true']) {
        const missing = await api(client, 'GET', path)
        expect(missing.status, path).toBe(422)
        const kind = path.startsWith('/event') ? 'events' : 'alarms'
        expect(missing.body).toMatchObject({ error: `${kind === 'events' ? 'event' : 'alarm'}/Invalid Data`, message: `Cannot fetch children ${kind} if parameter 'source' is not specified!` })
      }
      expect((await api(client, 'GET', `/alarm/alarms/count?dateFrom=yesterday`)).status).toBe(422)

      // managed objects: undocumented, the list filters apply (as @c8y/client's inventory.count sends them)
      await eventually(async () => {
        expect((await client.inventory.count({ type: `cnt-${unique}` })).data).toBe(3)
      })
      // verified: count ignores `query` (and `q`, `onlyRoots`), so `type` still applies next to it
      expect((await client.inventory.count({ type: `cnt-${unique}`, query: `$filter=(has(c8y_IsDevice))` })).data).toBe(3)
      expect((await client.inventory.count({ type: `cnt-${unique}`, fragmentType: 'c8y_IsDevice' })).data).toBe(2)
      expect((await client.inventory.count({ text: `cx-${unique}` } as any)).data).toBeGreaterThanOrEqual(1)

      // events and operations read "count" as an id, measurements cannot be read by id
      const event = await api(client, 'GET', '/event/events/count')
      expect(event).toMatchObject({ status: 404, body: { error: 'event/Not Found', message: `Finding device data from database failed : No event for gid 'count'!` } })
      const operation = await api(client, 'GET', '/devicecontrol/operations/count')
      expect(operation).toMatchObject({ status: 404, body: { error: 'devicecontrol/Not Found', message: `Finding device data from database failed : No operation for gid 'count'!` } })
      const measurement = await api(client, 'GET', '/measurement/measurements/count')
      expect(measurement).toMatchObject({ status: 405, body: { error: 'measurement/Method Not Allowed', message: 'Find by id is not supported by time series measurements!' } })
    },
  },
  {
    name: 'inventory: the owner of a managed object as its user (read only)',
    verifies: ['managed-object-user'],
    async run({ client, unique }) {
      // never PUT here: on a real tenant it disables the owner, which is the caller
      const me = (await getJson(client, '/user/currentUser')).userName
      const { data: own } = await client.inventory.create({ name: `owned-${unique}` })
      const mine = await getJson(client, `${MO}/${own.id}/user?withParents=true`)
      expect(mine).toMatchObject({ userName: me, enabled: true, customProperties: expect.any(Object) })
      expect(mine.self).toMatch(new RegExp(`/inventory/managedObjects/${own.id}/user$`))
      expect(Object.keys(mine)).toEqual(['userName', 'enabled', 'self', 'customProperties'])
      // an owner that is no user of the tenant
      const { data: foreign } = await client.inventory.create({ name: `foreign-${unique}`, owner: `ghost-${unique}` } as any)
      const ghost = await api(client, 'GET', `${MO}/${foreign.id}/user`)
      expect(ghost).toMatchObject({ status: 404, body: { error: 'users/Not Found', message: `Error retrieving user ghost-${unique}! : Cannot find document with ID ghost-${unique}` } })
      // PUT is only sent to the fake (a reserved `.test` host): on a real tenant
      // it changes a real user, and the probing account must not be touched
      if (new URL((client.core as unknown as { baseUrl: string }).baseUrl).hostname.endsWith('.test')) {
        const put = await api(client, 'PUT', `${MO}/${own.id}/user`, { enabled: true })
        expect(put).toMatchObject({ status: 200, body: { userName: me, enabled: true } })
      }
      const unknown = await api(client, 'GET', `${MO}/${UNKNOWN_ID}/user`)
      expect(unknown).toMatchObject({ status: 404, body: { error: 'inventory/Not Found', message: `Finding device data from database failed : No managedObject for id '${UNKNOWN_ID}'!` } })
    },
  },
]
