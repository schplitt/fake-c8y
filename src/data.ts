import { scheduleAvailability } from './availability'
import type { C8yAlarmSeverity, C8yAlarmStatus, C8yOperationStatus } from './capabilities.generated'
import type { DocumentCollection, StoredDocument, TenantData } from './store'
import { createDocument, openAlarm, RESOURCES, renderDocument, updateDocument } from './api/data'
import { addExternalId } from './api/identity'
import { createManagedObject, parentIndex, renderManagedObject } from './api/inventory'
import { createBinary } from './api/binaries'
import { renderBulkOperation } from './api/bulkoperations'
import type { C8yNewDeviceRequestStatus } from './api/registration'
import { createNewDeviceRequest, renderNewDeviceRequest } from './api/registration'
import { recordAudit, renderAuditRecord } from './api/audit'
import type { AuditChange } from './api/audit'
import { createRetentionRule } from './api/retention'
import type { C8yUsageStatisticsInput } from './api/statistics'
import { seedUsageStatistics } from './api/statistics'
import type { C8yTrustedCertificateInput } from './api/tenant-admin'
import { seedTrustedCertificates } from './api/tenant-admin'
import { addChild, CHILD_KINDS, PARENT_KIND } from './store'
import type { Collection } from './collection'
import { sourceId } from './api/http'
import type { C8yMeasurementGeneratorInput } from './generators'
import { generatedView, seedGenerators } from './generators'
import type { C8yServiceStateInput, C8yServiceStore } from './services'
import { serviceStateKey, serviceStore, toJson } from './services'
import type { C8yApplicationInput } from './api/applications'
import { renderApplication, seedApplications, visibleApplications } from './api/applications'
import { DEFAULT_ROLES } from './user-defaults'
import { createAssignment, createGroup, createInventoryRole, createUser, effectiveRoles, groupId, inventoryRoleId, NEW_USER_ROLES, PASSWORD, renderAssignment, renderGroup, renderInventoryRole, renderRole, renderUser, UserApiError } from './api/users'

/**
 * A managed object id, or an object with its `id` (e.g. a test framework's
 * lazy reference).
 */
export type C8yIdInput = string | { readonly id: string }

export function resolveId(input: C8yIdInput): string {
  return typeof input === 'string' ? input : input.id
}

/**
 * The id of a reference object: an instance of a class (not a plain object)
 * with a string `id`, e.g. a test framework's lazy reference. Plain objects are
 * matched field by field instead.
 * @param value - Any value
 */
function refId(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype === Object.prototype || prototype === null) {
    return undefined
  }
  const id = (value as { id?: unknown }).id
  return typeof id === 'string' ? id : undefined
}

/**
 * Input of `world.managedObject()` and `world.device()`.
 */
export interface C8yManagedObjectInput {
  name?: string
  type?: string
  /**
   * Defaults to the current user.
   */
  owner?: string
  /**
   * Child devices (references in `childDevices`).
   */
  children?: C8yIdInput[]
  /**
   * Child assets (references in `childAssets`).
   */
  assets?: C8yIdInput[]
  /**
   * Child additions (references in `childAdditions`).
   */
  additions?: C8yIdInput[]
  /**
   * External ids by type, e.g. `{ c8y_Serial: 'SN-1' }`.
   */
  externalIds?: Record<string, string>
  /**
   * Tenant to create it in. Defaults to the deployed tenant.
   */
  tenant?: string
  /**
   * Any fragments, e.g. `c8y_Hardware: { serialNumber: 'SN-1' }`.
   */
  [fragment: string]: unknown
}

interface SourcedInput {
  source: C8yIdInput
  type: string
  /**
   * Defaults to now.
   */
  time?: string
  [fragment: string]: unknown
}

export interface C8yMeasurementInput extends SourcedInput {}

export interface C8yEventInput extends SourcedInput {
  /**
   * Defaults to `type`.
   */
  text?: string
}

export interface C8yAlarmInput extends SourcedInput {
  /**
   * Defaults to `type`.
   */
  text?: string
  /**
   * Defaults to `MAJOR`.
   */
  severity?: C8yAlarmSeverity
  /**
   * Defaults to `ACTIVE`.
   */
  status?: C8yAlarmStatus
}

export interface C8yOperationInput {
  deviceId: C8yIdInput
  /**
   * Defaults to `PENDING`.
   */
  status?: C8yOperationStatus
  failureReason?: string
  [fragment: string]: unknown
}

export interface C8yNewDeviceRequestInput {
  /**
   * The device's external id.
   */
  id: string
  /**
   * Defaults to `WAITING_FOR_CONNECTION`. `PENDING_ACCEPTANCE` is a device
   * that has connected and waits for a user to accept it.
   */
  status?: C8yNewDeviceRequestStatus
  type?: string
  groupId?: C8yIdInput
  /**
   * Defaults to the current user.
   */
  owner?: string
}

/**
 * A user group to seed. `Role` narrows the role names (see `C8yUser`).
 */
export interface C8yGroupInput<Role extends string = string> {
  name: string
  description?: string
  /**
   * Global role names, e.g. `ROLE_ALARM_READ`.
   */
  roles?: Role[]
  customProperties?: Record<string, unknown>
}

/**
 * An inventory role to seed.
 */
export interface C8yInventoryRoleInput {
  name: string
  description?: string
  permissions?: Array<{ permission: 'ADMIN' | 'READ' | '*', scope: 'ALARM' | 'AUDIT' | 'EVENT' | 'MANAGED_OBJECT' | 'MEASUREMENT' | 'OPERATION' | '*', type: string }>
}

/**
 * A user to seed. `Role` narrows the role names (see `C8yUser`).
 */
export interface C8yUserInput<Role extends string = string> {
  /**
   * Case-sensitive, like on the platform.
   */
  userName: string
  /**
   * Defaults to the user name if it is an email address, else `<userName>@example.com`.
   */
  email?: string
  /**
   * Global role names assigned to the user directly, in addition to
   * `ROLE_USER_MANAGEMENT_OWN_READ` and `ROLE_USER_MANAGEMENT_OWN_ADMIN`,
   * which every new user gets like on the platform. To take them away,
   * delete them through the API (`DELETE /user/{tenant}/users/{user}/roles/{role}`).
   */
  roles?: Role[]
  /**
   * Groups the user is a member of, by name or id.
   */
  groups?: Array<string | number>
  /**
   * Inventory roles (by name or id) on managed objects.
   */
  inventoryAssignments?: Array<{ managedObject: C8yIdInput, roles: Array<string | number> }>
  /**
   * Password the user logs in with, checked with `passwords: 'check'`
   * (never rendered; not validated against the platform's password rules).
   * Without one (or with `''`), any password works.
   */
  password?: string
  customProperties?: Record<string, unknown>
  /**
   * Tenant to store the user in. `undefined`, `null`, or the seed's tenant
   * mean the seed's tenant; an empty string or a non-string throws. A user
   * of another tenant also gets the seed's custom `roles` in that tenant's
   * role catalogue; it cannot have `groups` or `inventoryAssignments`,
   * which would be looked up in the seed's tenant (seed() throws: seed it
   * with `{ tenant }` instead). Not a user field.
   */
  tenant?: string | null
  /**
   * Any other user fields: `firstName`, `lastName`, `phone`, `owner`, `enabled`, `devicePermissions`, ...
   */
  [field: string]: unknown
}

/**
 * A retention rule, validated like `POST /retention/retentions`. Filters
 * default to `*`.
 */
export interface C8yRetentionRuleInput {
  dataType?: 'ALARM' | 'AUDIT' | 'BULK_OPERATION' | 'EVENT' | 'MEASUREMENT' | 'OPERATION' | '*'
  fragmentType?: string
  type?: string
  source?: string
  /**
   * Maximum age in days.
   */
  maximumAge: number
  /**
   * Id to store it under (digits); defaults to a new one.
   */
  id?: string
}

/**
 * An audit record, e.g. history from before the eval started.
 */
export interface C8yAuditRecordInput {
  /**
   * Platform component, e.g. `Alarm`, `Operation`, `Inventory`, `Option`, `User`.
   */
  type: string
  /**
   * Summary, e.g. `Alarm created`.
   */
  activity: string
  text: string
  /**
   * The changed object (for options `category.key`, for users the user name).
   */
  source: C8yIdInput
  /**
   * Defaults to now.
   */
  time?: string
  /**
   * Defaults to the current user.
   */
  user?: string
  application?: string
  severity?: string
  changes?: AuditChange[]
  [fragment: string]: unknown
}

/**
 * Input of `world.seed()`. `Role` narrows the role names of `roles`,
 * `groups`, and `users` (see `C8yUser`); `world.seed()` takes any seed.
 */
export interface C8ySeed<Role extends string = string> {
  /**
   * Global roles to add to the tenant's role catalogue.
   */
  roles?: Role[]
  inventoryRoles?: C8yInventoryRoleInput[]
  groups?: Array<C8yGroupInput<Role>>
  users?: Array<C8yUserInput<Role>>
  measurements?: C8yMeasurementInput[]
  /**
   * Measurement history computed on read instead of stored: one document per
   * grid point and generator. Seeding reserves the ids of all grid points.
   */
  measurementGenerators?: C8yMeasurementGeneratorInput[]
  events?: C8yEventInput[]
  alarms?: C8yAlarmInput[]
  operations?: C8yOperationInput[]
  newDeviceRequests?: C8yNewDeviceRequestInput[]
  retentionRules?: C8yRetentionRuleInput[]
  /**
   * Seeded audit records. API writes add their own.
   */
  auditRecords?: C8yAuditRecordInput[]
  /**
   * State of service emulations (`world.service()`), as their handlers
   * read it with `ctx.store(store).get(key)`.
   */
  serviceState?: C8yServiceStateInput[]
  /**
   * Applications of the tenant, added or replaced (by `id`, else by `name`
   * and owner). Every tenant starts with the platform's default
   * applications (`DEFAULT_APPLICATIONS`).
   */
  applications?: C8yApplicationInput[]
  /**
   * `false` removes the default applications (and the subscriptions to
   * them) before `applications` are added.
   */
  defaultApplications?: false
  /**
   * Days of usage statistics (`GET /tenant/statistics`) before the trial;
   * a seeded day replaces an earlier seed of the same day. Requests add to
   * them, and the device counts of today come from the inventory.
   */
  usageStatistics?: C8yUsageStatisticsInput[]
  /**
   * Trusted certificates (`GET /tenant/tenants/{tenantId}/trusted-certificates`).
   */
  trustedCertificates?: C8yTrustedCertificateInput[]
  /**
   * Tenant to seed. Defaults to the deployed tenant.
   */
  tenant?: string
}

/**
 * What `world.seed()` created: the ids per seeded list, in input order, one
 * entry per input item. A list is here when the seed has it (also when it is
 * empty). The ids are the ones the API uses for the document, so they work in
 * `GET .../{id}` and `world.db.<collection>.get(id)`.
 *
 * Lists that create nothing addressable have no entry: `serviceState`,
 * `usageStatistics`, and `trustedCertificates` (keyed by the fingerprint you
 * give).
 */
export interface C8ySeedResult {
  /**
   * The role names, as given (a role that existed already stays as it is).
   */
  roles?: string[]
  inventoryRoles?: string[]
  groups?: string[]
  /**
   * The user names, as given (each in its own `tenant`, else the seed's).
   * Users of the same name in two tenants give the same name twice.
   */
  users?: string[]
  measurements?: string[]
  /**
   * One entry per generator: the ids reserved for its grid points. Grid
   * point `i` has the `i`-th id of the world's measurement id sequence from
   * `firstId` on, and ids sort like that sequence, so `firstId` and
   * `lastId` bound the generator's ids. `firstId` is the document at `from`
   * unless a gap covers it. A live generator (no `to`) also reserves ids for
   * points after the clock, so its `lastId` is a point in the future.
   */
  measurementGenerators?: Array<{ firstId: string, lastId: string }>
  events?: string[]
  alarms?: string[]
  operations?: string[]
  /**
   * The request ids, as given (the device's external id).
   */
  newDeviceRequests?: string[]
  retentionRules?: string[]
  auditRecords?: string[]
  /**
   * The id of each input's application: a new one, the given `id`, or the
   * id of the application it replaced (same `id`, else same `name` and
   * owner). Two inputs that replace the same application have the same id.
   */
  applications?: string[]
}

/**
 * What `seed()` returns for a given seed: every list the seed passes (and
 * does not leave possibly undefined) comes back as a required array, so
 * `const { alarms: [overheat] } = world.seed({ alarms: [...] })` typechecks.
 * Lists the seed leaves out stay optional.
 */
export type C8ySeedResultFor<S extends C8ySeed> = C8ySeedResult & {
  [K in keyof S as K extends keyof C8ySeedResult ? (undefined extends S[K] ? never : K) : never]-?: NonNullable<C8ySeedResult[K & keyof C8ySeedResult]>
}

const RESERVED = ['children', 'assets', 'additions', 'externalIds', 'tenant']

const ID_KINDS = { managedObjects: 'managed object', measurements: 'measurement', events: 'event', alarms: 'alarm', operations: 'operation', retentionRules: 'retention rule', auditRecords: 'audit record' } as const

/**
 * Checks the ids seed inputs give (seeds keep them): a digit string, for a
 * measurement also 24 lower-case hex characters; not used by a stored
 * document of the same kind in the tenant (binaries are managed objects,
 * generated measurements and the ids of their blocks are measurements), nor
 * twice in the list. The caller then moves the id sequence past them
 * (`jumpPast()`), before it writes.
 * @param data - Tenant the inputs go to
 * @param collection - Their kind
 * @param inputs - The inputs, some with an `id`
 * @param prefix - Start of the error message, e.g. `seed(): invalid event: `
 * @returns The given ids
 */
export function givenIds(data: TenantData, collection: keyof typeof ID_KINDS, inputs: readonly object[], prefix: string): string[] {
  const ids = new Set<string>()
  let view: ReturnType<typeof generatedView> | null = null
  for (const input of inputs) {
    const id = (input as { id?: unknown }).id
    if (id === undefined) {
      continue
    }
    if (typeof id !== 'string') {
      throw new TypeError(`${prefix}id must be a string`)
    }
    if (!/^[1-9]\d*$/.test(id) && !(collection === 'measurements' && /^[0-9a-f]{24}$/.test(id))) {
      throw new TypeError(`${prefix}id '${id}' must be digits without a leading zero${collection === 'measurements' ? ' or 24 lower-case hex characters' : ''}`)
    }
    if (collection === 'measurements' && view === null) {
      view = generatedView(data)
    }
    const stored = collection === 'measurements'
      ? data.measurements.has(id) || view?.locate(data.world.measurementSequence(id)) !== undefined
      : data[collection].has(id)
    if (stored || ids.has(id)) {
      throw new TypeError(`${prefix}${ID_KINDS[collection]} ${id} already exists`)
    }
    ids.add(id)
  }
  return [...ids]
}

/**
 * Creates a managed object from seed input.
 * @param data - Tenant to create it in
 * @param input - Seed input
 * @param owner - Owner when the input names none
 * @returns The new managed object's id
 */
export function createFromInput(data: TenantData, input: C8yManagedObjectInput, owner: string): string {
  const fragments = Object.fromEntries(Object.entries(input).filter(([key]) => !RESERVED.includes(key)))
  // a seed's id, checked by the caller (`givenIds()`)
  const document = createManagedObject(data, fragments, input.owner ?? owner, input.id as string | undefined)
  for (const [kind, children] of [['childDevices', input.children], ['childAssets', input.assets], ['childAdditions', input.additions]] as const) {
    for (const child of children ?? []) {
      addChild(data, document.id, kind, resolveId(child))
    }
  }
  for (const [type, externalId] of Object.entries(input.externalIds ?? {})) {
    const result = addExternalId(data, document.id, type, externalId)
    if (result instanceof Response) {
      throw new TypeError(`external id ${type}/${externalId} already exists`)
    }
  }
  return document.id
}

/**
 * Input of `world.binary()`.
 */
export interface C8yBinaryInput {
  /**
   * File name.
   */
  name: string
  /**
   * File content.
   */
  content: string | Uint8Array
  /**
   * Content type. Defaults to `text/plain` for strings, `application/octet-stream` otherwise.
   */
  contentType?: string
  /**
   * Tenant to create it in. Defaults to the deployed tenant.
   */
  tenant?: string
  /**
   * Any other managed object fragments.
   */
  [fragment: string]: unknown
}

/**
 * Creates an inventory binary from seed input.
 * @param data - Tenant to create it in
 * @param input - Binary input
 * @param owner - Owner user name
 * @returns The new binary's id
 */
export function createBinaryFromInput(data: TenantData, input: C8yBinaryInput, owner: string): string {
  const { name, content, contentType, tenant: _tenant, id, ...fragments } = input
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const document = createBinary(data, {
    bytes,
    contentType: contentType ?? (typeof content === 'string' ? 'text/plain' : 'application/octet-stream'),
    name,
  }, { name, ...fragments }, owner, id as string | undefined)
  return document.id
}

/**
 * Stored file content, as read by `world.db.binaries.content()`.
 */
export interface C8yBinaryContent {
  name: string
  contentType: string
  bytes: Uint8Array
  /**
   * The content decoded as UTF-8.
   */
  text: () => string
}

function toContent(content: { name: string, contentType: string, bytes: Uint8Array } | undefined): C8yBinaryContent | undefined {
  return content && { ...content, text: () => new TextDecoder().decode(content.bytes) }
}

function seedInto(data: TenantData, collection: Exclude<DocumentCollection, 'managedObjects'>, { id, ...input }: Record<string, unknown>): string {
  const resource = Object.values(RESOURCES).find((item) => item.collection === collection)!
  const now = data.world.now()
  const body: Record<string, unknown> = { time: now, ...input }
  if ('source' in input) {
    body.source = { id: resolveId(input.source as C8yIdInput) }
  }
  if (collection === 'events' || collection === 'alarms') {
    body.text ??= body.type
  }
  if (collection === 'alarms') {
    body.severity ??= 'MAJOR'
  }
  if (collection === 'operations') {
    delete body.time
    // applied as an update below: the platform rejects them on create
    delete body.status
    delete body.failureReason
    body.deviceId = resolveId(input.deviceId as C8yIdInput)
  }
  // a seed's id, checked in applySeed() (requests keep answering 422 for one)
  const result = createDocument(data, resource, body, undefined, false, id as string | undefined)
  if (result instanceof Response) {
    throw new TypeError(`seed(): invalid ${collection.slice(0, -1)}: ${(result as Response & { message?: string }).message ?? result.status}`)
  }
  if (collection === 'operations' && (input.status !== undefined || input.failureReason !== undefined)) {
    const updated = updateDocument(data, resource, result, { status: input.status ?? 'PENDING', failureReason: input.failureReason })
    if (updated instanceof Response) {
      throw new TypeError(`seed(): invalid operation: ${(updated as Response & { message?: string }).message ?? updated.status}`)
    }
  }
  return result.id
}

/**
 * Reads and writes the tenants a seed touches besides its own.
 */
export interface SeedTenants {
  /**
   * The tenant's data if the world (or its base) has the tenant, without creating it.
   */
  existing: (tenant: string) => TenantData | undefined
  /**
   * The tenant's data, created if needed (for writes).
   */
  data: (tenant: string) => TenantData
}

/**
 * The tenant of each seeded user (its own `tenant`, else the seed's),
 * with the user checks that can run before anything is written: the
 * tenant itself, `groups` and `inventoryAssignments` of a user of another
 * tenant (they would be looked up in the seed's tenant), duplicate user
 * names (within the seed and against stored users), and unknown roles
 * (the seed's own `roles` count).
 * @param data - The seed's tenant
 * @param seed - Data to seed
 * @param tenants - The world's other tenants
 * @returns The tenant of each user, in input order
 */
function userTenants(data: TenantData, seed: C8ySeed, tenants: SeedTenants): string[] {
  const seen = new Map<string, Set<string>>()
  const custom = new Set(seed.roles ?? [])
  return (seed.users ?? []).map((input) => {
    const { tenant } = input
    const invalid = (message: string) => new TypeError(`seed(): invalid user ${input.userName}: ${message}`)
    if (tenant !== undefined && tenant !== null && (typeof tenant !== 'string' || tenant === '')) {
      throw invalid('tenant must be a non-empty string')
    }
    const name = typeof tenant === 'string' ? tenant : data.tenant
    if (name !== data.tenant) {
      for (const field of ['groups', 'inventoryAssignments'] as const) {
        if (input[field]?.length) {
          throw new TypeError(`seed(): user ${input.userName} has tenant ${name}, but the seed is for ${data.tenant} and its ${field} would be looked up there: seed it with { tenant: '${name}' }`)
        }
      }
    }
    const target = name === data.tenant ? data : tenants.existing(name)
    const names = seen.get(name) ?? new Set<string>()
    seen.set(name, names)
    // the messages of createUser(), which would reject them after earlier writes
    if (names.has(input.userName) || target?.users.has(input.userName)) {
      throw invalid(`User with username or alias '${input.userName}' already exists! : Duplicated: ${input.userName}`)
    }
    names.add(input.userName)
    // a tenant the world does not have yet starts with the default catalogue
    const known = (role: string) => custom.has(role) || (target ? target.roles.has(role) : DEFAULT_ROLES.includes(role))
    if (!(input.roles ?? []).every(known)) {
      throw invalid('The Given Role does not exist.')
    }
    return name
  })
}

function seedUsers(data: TenantData, seed: C8ySeed, result: C8ySeedResult, tenants: string[], tenantOf: SeedTenants['data']): void {
  const attempt = <T>(what: string, write: () => T): T => {
    try {
      return write()
    } catch (error) {
      throw new TypeError(`seed(): invalid ${what}: ${error instanceof UserApiError || error instanceof TypeError ? error.message : String(error)}`)
    }
  }
  if (seed.roles) {
    // users of other tenants may have the seed's custom roles too
    for (const name of new Set([data.tenant, ...tenants])) {
      const target = name === data.tenant ? data : tenantOf(name)
      for (const role of seed.roles) {
        target.roles.set(role, role)
      }
    }
    result.roles = [...seed.roles]
  }
  if (seed.inventoryRoles) {
    result.inventoryRoles = seed.inventoryRoles.map((role) => attempt(`inventory role ${role.name}`, () => createInventoryRole(data, { ...role })).id)
  }
  if (seed.groups) {
    result.groups = seed.groups.map((group) => attempt(`group ${group.name}`, () => createGroup(data, { ...group })).id)
  }
  if (seed.users) {
    result.users = seed.users.map((input) => input.userName)
  }
  for (const [index, input] of (seed.users ?? []).entries()) {
    const target = tenants[index] === data.tenant ? data : tenantOf(tenants[index]!)
    // the tenant picks where the user is stored; it is not a user field
    const { roles = [], groups = [], inventoryAssignments = [], tenant: _tenant, password, ...fields } = input
    attempt(`user ${input.userName}`, () => {
      const email = input.email ?? (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.userName) ? input.userName : `${input.userName}@example.com`)
      // `createUser()` requires a password but does not keep one while
      // seeding: this placeholder only passes that check. The input's own
      // `password` (if not empty) is stored below.
      // verified (user-default-roles): every new user starts with the two OWN roles
      createUser(target, { ...fields, email, password: 'Seeded-Password-1' }, [...new Set([...NEW_USER_ROLES, ...roles])], { seeding: true })
      target.users.update(input.userName, (user) => {
        user.groups = [...new Set(groups.map((group) => groupId(target, group)))]
        if (password !== undefined && password !== '') {
          user[PASSWORD] = password
        }
      })
      for (const assignment of inventoryAssignments) {
        createAssignment(target, input.userName, { managedObject: resolveId(assignment.managedObject), roles: assignment.roles.map((role) => ({ id: inventoryRoleId(target, role) })) })
      }
    })
  }
}

/**
 * Seeds user management data, measurements, events, alarms, operations, new device requests,
 * retention rules, and audit records (validated like API writes).
 * @param data - Tenant to seed
 * @param seed - Data to seed
 * @param user - User of seeded audit records and new device requests that name none
 * @param tenants - The world's other tenants, for users with their own `tenant`
 * @returns The ids per seeded list, in input order
 */
export function applySeed(data: TenantData, seed: C8ySeed, user: string, tenants: SeedTenants): C8ySeedResult {
  const userTenantNames = userTenants(data, seed, tenants)
  // every given id is checked before anything is written, and the sequence
  // moves past them first, so the documents without one get other ids
  const given = (['measurements', 'events', 'alarms', 'operations', 'retentionRules', 'auditRecords'] as const)
    .flatMap((collection) => givenIds(data, collection, seed[collection] ?? [], `seed(): invalid ${ID_KINDS[collection]}: `))
  // an alarm with a given id must not vanish into the platform's
  // de-duplication (createDocument(): an open alarm of the same source and
  // type, the new one not CLEARED), stored or earlier in the list
  const open = new Map<string, string>()
  for (const alarm of seed.alarms ?? []) {
    if (alarm.source === undefined || alarm.type === undefined || alarm.status === 'CLEARED') {
      continue
    }
    const source = resolveId(alarm.source)
    const key = `${source}\u0000${String(alarm.type)}`
    const stored = open.has(key) ? undefined : openAlarm(data, source, String(alarm.type))
    const earlier = open.get(key) ?? (stored && `open alarm ${stored.id}`)
    if (earlier !== undefined && alarm.id !== undefined) {
      throw new TypeError(`seed(): invalid alarm: id ${alarm.id} would merge into ${earlier}`)
    }
    open.set(key, earlier ?? (alarm.id !== undefined ? `open alarm ${alarm.id}` : `the open alarm of source ${source} and type ${String(alarm.type)}`))
  }
  for (const id of given) {
    data.world.jumpPast(id)
  }
  const result: C8ySeedResult = {}
  seedUsers(data, seed, result, userTenantNames, tenants.data)
  if (seed.measurements) {
    result.measurements = seed.measurements.map((measurement) => seedInto(data, 'measurements', measurement))
  }
  if (seed.measurementGenerators) {
    const generators = seed.measurementGenerators.map((generator) => {
      const source = resolveId(generator.source)
      if (!data.managedObjects.has(source)) {
        throw new TypeError(`seed(): invalid measurement generator: source ${source} does not exist`)
      }
      return { ...generator, source }
    })
    const blocks = seedGenerators(data.measurementGenerators, generators, data.world.reserveIds, Date.parse(data.world.now()))
    for (const generator of generators) {
      // generated data keeps a monitored device available
      scheduleAvailability(data, generator.source)
    }
    result.measurementGenerators = blocks.map(({ idStart, block }) => ({ firstId: data.world.measurementId(idStart), lastId: data.world.measurementId(idStart + block - 1) }))
  }
  if (seed.events) {
    result.events = seed.events.map((event) => seedInto(data, 'events', event))
  }
  if (seed.alarms) {
    result.alarms = seed.alarms.map((alarm) => seedInto(data, 'alarms', alarm))
  }
  if (seed.operations) {
    result.operations = seed.operations.map((operation) => seedInto(data, 'operations', operation as Record<string, unknown>))
  }
  if (seed.newDeviceRequests) {
    result.newDeviceRequests = seed.newDeviceRequests.map(({ status, owner: requestOwner, groupId, ...input }) => {
      const created = createNewDeviceRequest(data, { ...input, ...(groupId !== undefined ? { groupId: resolveId(groupId) } : {}) }, requestOwner ?? user)
      if (created instanceof Response) {
        throw new TypeError(`seed(): invalid new device request: ${(created as Response & { message?: string }).message ?? created.status}`)
      }
      if (status !== undefined) {
        data.newDeviceRequests.set(created.id, { ...created, status })
      }
      return created.id
    })
  }
  if (seed.retentionRules) {
    result.retentionRules = seed.retentionRules.map(({ id, ...rule }) => {
      const created = createRetentionRule(data, { ...rule }, id)
      if (created instanceof Response) {
        throw new TypeError(`seed(): invalid retention rule: ${(created as Response & { message?: string }).message ?? created.status}`)
      }
      return created.id
    })
  }
  if (seed.auditRecords) {
    result.auditRecords = seed.auditRecords.map(({ id, type, activity, text, source, time, user: recordUser, application, severity, changes, ...fragments }) => recordAudit(data, {
      ...(id !== undefined ? { id: id as string } : {}),
      type,
      activity,
      text,
      source: resolveId(source),
      user: recordUser ?? user,
      fragments,
      ...(time !== undefined ? { time } : {}),
      ...(application !== undefined ? { application } : {}),
      ...(severity !== undefined ? { severity } : {}),
      ...(changes !== undefined ? { changes } : {}),
    })!.id)
  }
  for (const { service, store = 'default', key, value } of seed.serviceState ?? []) {
    data.serviceState.set(serviceStateKey(service, store, key), toJson(value))
  }
  if (seed.defaultApplications === false || seed.applications) {
    const ids = seedApplications(data, seed.applications ?? [], seed.defaultApplications === false)
    if (seed.applications) {
      result.applications = ids
    }
  }
  seedUsageStatistics(data, seed.usageStatistics ?? [])
  seedTrustedCertificates(data, seed.trustedCertificates ?? [])
  return result
}

/**
 * Filter for `world.db.*.find()`: partial match, or a predicate.
 */
export type C8yDbFilter = Record<string, unknown> | ((document: Record<string, any>) => boolean)

function matches(value: unknown, expected: unknown): boolean {
  const expectedId = refId(expected)
  if (expectedId !== undefined) {
    return (value as { id?: string } | undefined)?.id === expectedId || value === expectedId
  }
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    return Object.entries(expected).every(([key, item]) => matches(value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined, item))
  }
  return value === expected
}

function filterDocuments<T extends Record<string, unknown>>(documents: T[], filter?: C8yDbFilter): T[] {
  if (!filter) {
    return documents
  }
  if (typeof filter === 'function') {
    return documents.filter(filter)
  }
  const entries = Object.entries(filter)
  return documents.filter((document) => entries.every(([key, expected]) => matchesEntry(document, key, expected)))
}

function matchesEntry(document: Record<string, unknown>, key: string, expected: unknown): boolean {
  const expectedId = idOf(key, expected)
  if (expectedId !== undefined) {
    const actual = key === 'source' ? (document.source as { id?: string } | undefined)?.id : document.deviceId
    return actual === expectedId
  }
  return matches(Object.hasOwn(document, key) ? document[key] : undefined, expected)
}

/**
 * The id a `source` or `deviceId` filter compares (a string or a ref).
 * @param key
 * @param expected
 */
function idOf(key: string, expected: unknown): string | undefined {
  return key === 'source' || key === 'deviceId' ? (typeof expected === 'string' ? expected : refId(expected)) : undefined
}

/**
 * Fields a render adds or changes: a filter on them can only be checked on
 * the rendered document (except `source` and `deviceId` by id).
 */
const RENDERED_FIELDS = new Set(['self', 'source', 'creationTime', 'deviceName', '__agentId', ...CHILD_KINDS, ...Object.values(PARENT_KIND)])

/**
 * The stored documents that can match a partial filter: the filter's fields
 * a render leaves as stored are checked before rendering, and a `source` id
 * takes the documents from the source index.
 * @param collection - The stored documents
 * @param filter - The filter
 * @param indexed - Whether the collection has a source index
 */
function candidates(collection: Collection<StoredDocument>, filter: C8yDbFilter | undefined, indexed: boolean): Iterable<StoredDocument> {
  if (!filter || typeof filter === 'function') {
    return collection.values()
  }
  const checks = Object.entries(filter).filter(([key, expected]) => !RENDERED_FIELDS.has(key) || idOf(key, expected) !== undefined)
  const source = idOf('source', filter.source)
  const documents: Iterable<Readonly<StoredDocument>> = indexed && Object.hasOwn(filter, 'source') && source !== undefined
    ? collection.groupedBy(sourceId)(source).map((key) => collection.get(key)!)
    : collection.values()
  if (checks.length === 0) {
    return documents as Iterable<StoredDocument>
  }
  return [...documents].filter((document) => checks.every(([key, expected]) => matchesEntry(document, key, expected))) as StoredDocument[]
}

/**
 * Read access to one collection of the fake tenant.
 */
export interface C8yDbCollection<T> {
  /**
   * Object by id (or ref).
   */
  get: (id: C8yIdInput) => T | undefined
  /**
   * Objects matching a partial object (refs and ids match `source`/`deviceId`) or a predicate, in creation order.
   */
  find: (filter?: C8yDbFilter) => T[]
}

function collectionView(tenant: () => TenantData, collection: DocumentCollection): C8yDbCollection<Record<string, any>> {
  const render = (data: TenantData, documents: Iterable<StoredDocument>) => {
    if (collection === 'managedObjects') {
      const parents = parentIndex(data)
      return [...documents].map((document) => renderManagedObject(data, document, { withParents: true, parents, withLatestValues: true }))
    }
    const resource = Object.values(RESOURCES).find((item) => item.collection === collection)!
    return [...documents].map((document) => renderDocument(data, resource, document))
  }
  const generated = (data: TenantData) => collection === 'measurements' ? generatedView(data) : undefined
  return {
    get: (id) => {
      const data = tenant()
      const document = data[collection].get(resolveId(id)) ?? generated(data)?.get(resolveId(id))
      return document && render(data, [document])[0]
    },
    find: (filter) => {
      const data = tenant()
      const view = generated(data)
      if (!view) {
        return filterDocuments(render(data, candidates(data[collection], filter, collection !== 'managedObjects')), filter)
      }
      // generated history can be large: only the filter's source, one document at a time
      const source = filter && typeof filter === 'object' && filter.source !== undefined ? (typeof filter.source === 'string' ? filter.source : refId(filter.source)) : undefined
      const sources = source === undefined ? undefined : new Set([source])
      const stored = source === undefined ? data.measurements.values() : data.measurements.groupedBy(sourceId)(source).map((key) => data.measurements.get(key)!)
      const found: Array<Record<string, any>> = []
      for (const document of view.documents(sources ? { sources } : {}, stored)) {
        found.push(...filterDocuments(render(data, [document]), filter))
      }
      return found
    },
  }
}

/**
 * Read (and limited write) access to the fake tenant's data.
 */
export interface C8yDb {
  managedObjects: C8yDbCollection<Record<string, any>>
  measurements: C8yDbCollection<Record<string, any>>
  events: C8yDbCollection<Record<string, any>> & {
    /**
     * Attachment (binary) of an event.
     */
    attachment: (id: C8yIdInput) => C8yBinaryContent | undefined
  }
  binaries: C8yDbCollection<Record<string, any>> & {
    /**
     * Content of an inventory binary.
     */
    content: (id: C8yIdInput) => C8yBinaryContent | undefined
  }
  alarms: C8yDbCollection<Record<string, any>>
  operations: C8yDbCollection<Record<string, any>> & {
    /**
     * Updates an operation like a device agent would, e.g.
     * `{ status: 'SUCCESSFUL' }` or `{ status: 'FAILED', failureReason }`.
     */
    update: (id: C8yIdInput, update: { status: C8yOperationStatus, failureReason?: string, [fragment: string]: unknown }) => void
  }
  externalIds: {
    /**
     * External ids, optionally of one managed object.
     */
    find: (managedObject?: C8yIdInput) => Array<{ type: string, externalId: string, managedObjectId: string }>
  }
  retentionRules: C8yDbCollection<Record<string, any>>
  /**
   * Audit records, seeded and written by API requests, in creation order.
   */
  auditRecords: C8yDbCollection<Record<string, any>>
  /**
   * Users by user name, as `GET /user/{tenantId}/users/{userId}` renders them.
   */
  users: C8yDbCollection<Record<string, any>> & {
    /**
     * Global roles of a user: its own and its groups' roles.
     */
    effectiveRoles: (userName: string) => string[]
  }
  /**
   * User groups by id, as the user API renders them.
   */
  groups: C8yDbCollection<Record<string, any>>
  /**
   * The tenant's global roles by name.
   */
  roles: C8yDbCollection<Record<string, any>>
  /**
   * Inventory roles by id.
   */
  inventoryRoles: C8yDbCollection<Record<string, any>>
  /**
   * Inventory assignments by id, each with the `user` it belongs to.
   */
  inventoryAssignments: C8yDbCollection<Record<string, any>>
  /**
   * Bulk operations as the API shows them (numeric `id`, live `progress`).
   */
  bulkOperations: C8yDbCollection<Record<string, any>>
  newDeviceRequests: C8yDbCollection<Record<string, any>> & {
    /**
     * Moves a request from WAITING_FOR_CONNECTION to PENDING_ACCEPTANCE, like
     * the device's first credentials poll does on the platform.
     */
    connect: (id: string) => void
  }
  /**
   * State of a service emulation (`world.service()`) in the tenant: one of
   * its stores (default: `'default'`), read-only.
   */
  serviceState: (service: string, store?: string) => Pick<C8yServiceStore, 'get' | 'list'>
  /**
   * The applications the tenant owns or is subscribed to, as the API shows
   * them, each with `subscribed`.
   */
  applications: C8yDbCollection<Record<string, any>>
  /**
   * The same views for another tenant's data.
   */
  tenant: (tenant: string) => Omit<C8yDb, 'tenant'>
}

/**
 * Views on one tenant's data.
 * @param tenant - Returns the tenant's data (looked up on every access)
 */
export function createDb(tenant: () => TenantData): Omit<C8yDb, 'tenant'> {
  return {
    managedObjects: collectionView(tenant, 'managedObjects'),
    measurements: collectionView(tenant, 'measurements'),
    events: {
      ...collectionView(tenant, 'events'),
      attachment: (id) => toContent(tenant().eventBinaries.get(resolveId(id))),
    },
    binaries: {
      get: (id) => {
        const document = collectionView(tenant, 'managedObjects').get(id)
        return document?.c8y_IsBinary !== undefined ? document : undefined
      },
      find: (filter) => collectionView(tenant, 'managedObjects').find(filter).filter((document) => document.c8y_IsBinary !== undefined),
      content: (id) => toContent(tenant().binaries.get(resolveId(id))),
    },
    alarms: collectionView(tenant, 'alarms'),
    operations: {
      ...collectionView(tenant, 'operations'),
      update(id, update) {
        const operation = tenant().operations.get(resolveId(id))
        if (!operation) {
          throw new TypeError(`world.db.operations.update(): no operation ${resolveId(id)}`)
        }
        const result = updateDocument(tenant(), RESOURCES.devicecontrol, operation, update)
        if (result instanceof Response) {
          throw new TypeError(`world.db.operations.update(): ${(result as Response & { message?: string }).message ?? result.status}`)
        }
      },
    },
    externalIds: {
      find: (managedObject) => [...tenant().externalIds.values()].filter((entry) => managedObject === undefined || entry.managedObjectId === resolveId(managedObject)).map((entry) => ({ ...entry })),
    },
    users: {
      ...renderedView(() => [...tenant().users.values()].map((user) => renderUser(tenant(), user))),
      effectiveRoles: (userName) => {
        const user = tenant().users.get(userName)
        return user ? effectiveRoles(tenant(), user) : []
      },
    },
    groups: renderedView(() => [...tenant().groups.values()].map((group) => renderGroup(tenant(), group))),
    roles: renderedView(() => [...tenant().roles.keys()].map((role) => renderRole(tenant(), role))),
    inventoryRoles: renderedView(() => [...tenant().inventoryRoles.values()].map((role) => renderInventoryRole(tenant(), role))),
    inventoryAssignments: renderedView(() => [...tenant().inventoryAssignments.values()].map((assignment) => ({ ...renderAssignment(tenant(), assignment), user: assignment.user }))),
    bulkOperations: {
      get: (id) => {
        const data = tenant()
        const bulk = data.bulkOperations.get(String(resolveId(id)))
        return bulk && renderBulkOperation(data, bulk)
      },
      find: (filter) => {
        const data = tenant()
        return filterDocuments([...data.bulkOperations.values()].map((bulk) => renderBulkOperation(data, bulk)), filter)
      },
    },
    newDeviceRequests: {
      get: (id) => {
        const data = tenant()
        const request = data.newDeviceRequests.get(resolveId(id))
        return request && renderNewDeviceRequest(data, request)
      },
      find: (filter) => {
        const data = tenant()
        return filterDocuments([...data.newDeviceRequests.values()].map((request) => renderNewDeviceRequest(data, request)), filter)
      },
      connect(id) {
        const request = tenant().newDeviceRequests.get(id)
        if (request?.status !== 'WAITING_FOR_CONNECTION') {
          throw new TypeError(`world.db.newDeviceRequests.connect(): no request ${id} waiting for connection`)
        }
        tenant().newDeviceRequests.set(id, { ...request, status: 'PENDING_ACCEPTANCE' })
      },
    },
    retentionRules: plainView(() => [...tenant().retentionRules.values()].map((rule) => ({ ...rule }))),
    applications: plainView(() => {
      const data = tenant()
      return visibleApplications(data).map((application) => ({ ...renderApplication(data, application), subscribed: data.applicationSubscriptions.has(application.id) }))
    }),
    auditRecords: plainView(() => {
      const data = tenant()
      return [...data.auditRecords.values()].map((record) => renderAuditRecord(data, record))
    }),
    serviceState: (service, store = 'default') => {
      const { get, list } = serviceStore(tenant, service, store)
      return { get, list }
    },
  }
}

function plainView(documents: () => Array<Record<string, any>>): C8yDbCollection<Record<string, any>> {
  return {
    get: (id) => documents().find((document) => document.id === resolveId(id)),
    find: (filter) => filterDocuments(documents(), filter),
  }
}

/**
 * A db view over rendered documents with string ids.
 * @param rendered - Renders all documents
 */
function renderedView(rendered: () => Array<Record<string, any>>): C8yDbCollection<Record<string, any>> {
  return {
    get: (id) => rendered().find((document) => String(document.id) === resolveId(id)),
    find: (filter) => filterDocuments(rendered(), filter),
  }
}
