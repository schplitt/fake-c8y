import { expect } from 'vitest'
import type { Client } from '@c8y/client'
import type { ContractScenario } from '../helpers'
import { withRestrictedUser } from './roles'

async function read(client: Client, path: string, accept = 'application/json') {
  const res = await client.core.fetch(path, { headers: { accept } })
  const text = await res.text()
  return { status: res.status, type: res.headers.get('content-type'), body: text ? JSON.parse(text) : undefined }
}

export const featuresScenarios: ContractScenario[] = [
  {
    name: 'features: the feature toggles of the tenant',
    verifies: ['features-list'],
    async run({ client, tenant, unique }) {
      const list = await read(client, '/features')
      expect(list.status).toBe(200)
      expect(list.type).toBe('application/json')
      // a bare array, no paging
      expect(Array.isArray(list.body)).toBe(true)
      expect(list.body.length).toBeGreaterThan(1)
      for (const feature of list.body) {
        expect(Object.keys(feature)).toEqual(['key', 'phase', 'active', 'strategy', 'name', 'description'])
        expect(feature).toMatchObject({
          key: expect.any(String),
          phase: expect.stringMatching(/^(IN_DEVELOPMENT|PRIVATE_PREVIEW|PUBLIC_PREVIEW|GENERALLY_AVAILABLE)$/),
          active: expect.any(Boolean),
          strategy: expect.stringMatching(/^(DEFAULT|TENANT)$/),
          name: expect.any(String),
          description: expect.any(String),
        })
      }
      // ordered by key
      const keys = list.body.map((feature: any) => feature.key)
      expect(keys).toEqual([...keys].sort())
      // query parameters are ignored
      for (const query of ['pageSize=1', 'pageSize=1&currentPage=2', 'withTotalPages=true', 'pageSize=abc', 'nope=1']) {
        expect(await read(client, `/features?${query}`)).toEqual(list)
      }
      // a vendor type is not acceptable
      expect((await read(client, '/features', 'application/vnd.com.nsn.cumulocity.option+json')).status).toBe(406)

      const first = list.body[0]
      expect(await read(client, `/features/${first.key}`)).toEqual({ status: 200, type: 'application/json', body: first })
      expect(await read(client, `/features/${first.key}?nope=1`)).toEqual({ status: 200, type: 'application/json', body: first })
      // an unknown key answers 404 without a body
      expect(await read(client, `/features/${unique}.nope`)).toEqual({ status: 404, type: null, body: undefined })

      // every user, no role needed
      await withRestrictedUser(client, tenant, unique, async ({ as }) => {
        expect(await as('GET', '/features')).toEqual({ status: 200, body: list.body })
        expect(await as('GET', `/features/${first.key}`)).toEqual({ status: 200, body: first })
        expect(await as('GET', `/features/${unique}.nope`)).toEqual({ status: 404, body: undefined })
      })
    },
  },
]
