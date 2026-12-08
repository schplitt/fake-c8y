import type { World } from './index'

/**
 * The user calling the platform (returned by `GET /user/currentUser`). The
 * world stores it as a user of its tenant, so the user API sees it too.
 *
 * `Role` narrows the role names, e.g. to a service's known roles. Add
 * `(string & {})` to the union to keep other names allowed while editors
 * still suggest the known ones.
 */
export interface C8yUser<Role extends string = string> {
  userName: string
  /**
   * Global roles assigned to the user directly. Its effective roles are these
   * plus the roles of its `groups`.
   */
  roles?: Role[]
  /**
   * Tenant the user belongs to: the tenant it is stored in and that
   * `/user/currentUser` matches Basic auth against.
   * @default the deployed tenant
   */
  tenant?: string
  /**
   * Password of the stored user, checked with `passwords: 'check'` for
   * requests with Basic auth of this user (never rendered). Without one (or
   * with `''`), any password works. Requests without Basic auth are this user regardless.
   */
  password?: string
  /**
   * Groups the user is a member of, by name or id (e.g. `['admins']`). Their
   * roles add to the effective roles.
   */
  groups?: Array<string | number>
  /**
   * Any other `ICurrentUser` fields (email, firstName, …).
   */
  [field: string]: unknown
}

/**
 * Service user credentials of a tenant subscribed to the microservice.
 */
export interface C8ySubscription {
  tenant: string
  user: string
  password: string
}

/**
 * State of the fake Cumulocity platform: the baseline a world starts (and
 * resets) with, and partial updates in `world.apply()`.
 *
 * `Role` narrows the role names of `user`, `OptionKey` the keys of
 * `tenantOptions` (other keys stay allowed: `OptionKey` adds suggestions, it
 * does not forbid). A narrowed state is still a `C8yWorldState`, so it passes
 * to `createWorld()` and `world.apply()` as it is.
 */
export interface C8yWorldState<Role extends string = string, OptionKey extends string = string> {
  /**
   * Tenant the microservice is deployed in (the bootstrap tenant).
   * @default 't12345'
   */
  tenant?: string
  /**
   * User calling the microservice. `null` makes `GET /user/currentUser`
   * answer 401.
   * @default { userName: 'test-user', roles: [] }
   */
  user?: C8yUser<Role> | null
  /**
   * Tenants subscribed to the microservice, with their service users.
   * @default one subscription for the deployed tenant
   */
  subscriptions?: C8ySubscription[]
  /**
   * Tenant options of the microservice's own settings category, in the deployed tenant.
   */
  tenantOptions?: Partial<Record<OptionKey, string>> & Record<string, string>
}

/**
 * A request the microservice sent to the (fake) platform.
 */
export interface C8yRequest {
  /**
   * Number of the request in the world's call log (from 1, again after a
   * reset).
   */
  id: number
  /**
   * For a request a service emulation sent while answering another one
   * (`ctx.fetch()`): the `id` of that request. Following the links gives
   * the trace, e.g. agent -> service -> platform.
   */
  parent?: number
  method: string
  /**
   * Path without query, e.g. `/inventory/managedObjects/42`.
   */
  path: string
  query: Record<string, string>
  /**
   * Parsed JSON body, raw text, or `undefined` (also for multipart and
   * binary bodies: an override reads their bytes from its request copy).
   */
  body: unknown
  headers: Record<string, string>
  /**
   * Tenant the request works in: the caller's tenant (Basic auth prefix),
   * else the deployed tenant. The fake does not read `targetTenant`.
   */
  tenant: string
  /**
   * User name from basic auth, if any.
   */
  user: string | undefined
  /**
   * HTTP status of the answer, set once the world answered the request.
   */
  status?: number
  /**
   * How long the world took to answer, in milliseconds of host time (not the
   * trial clock), set with `status`.
   */
  durationMs?: number
  /**
   * Set when the caller's signal fired before the answer: the caller got the
   * signal's reason, while the world still answered the request.
   */
  aborted?: true
  /**
   * Set when the answer was a network error: an override (or a service
   * handler) returned `Response.error()`, so the caller's `fetch` rejected
   * with a `TypeError` instead of getting a response. `status` is `0`.
   */
  networkError?: true
  /**
   * The context path of the registered service (`world.service()`) that
   * answered the request, for a request to `/service/<contextPath>/**` that
   * reached its handler.
   */
  service?: string
  /**
   * The documents the request wrote, in order: managed objects,
   * measurements, events, alarms, and operations it created, updated, or
   * deleted (audit records and the platform's own time-based work are left
   * out). An eval reads who changed what from it, following `parent` up to
   * the service that sent the request.
   */
  writes?: C8yWrite[]
}

/**
 * A document a request wrote (`C8yRequest.writes`).
 */
export interface C8yWrite {
  collection: 'managedObjects' | 'measurements' | 'events' | 'alarms' | 'operations'
  id: string
  action: 'created' | 'updated' | 'deleted'
}

/**
 * A platform request the fake tenant could not answer.
 */
export interface C8yUnhandledRequest extends C8yRequest {
  /**
   * Why the fake tenant could not answer it.
   */
  reason: string
  /**
   * What the fake is missing:
   * - `'endpoint'`: an endpoint of the platform's API (in its OpenAPI spec,
   *   or one of the few real endpoints the spec lacks that the public
   *   `@c8y/client` package calls) that the fake does not emulate.
   * - `'feature'`: an emulated endpoint, but a query parameter or a variant of
   *   the request (e.g. a bulk operation on a dynamic group) is not emulated.
   * - `'outside-spec'`: a path outside the core API's spec and outside
   *   `/service/**`. The platform answers it somehow; the fake cannot know
   *   how. (A microservice without an override answers 404 like the
   *   platform, in `platformErrors`.)
   * - `'error'`: the fake (or a `world.override()` handler) threw while
   *   answering; the world answered 500.
   */
  kind: 'endpoint' | 'feature' | 'outside-spec' | 'error'
}

/**
 * Whether the requests since the last reset stayed inside the emulation, for
 * an eval harness to tell a trial it can grade from one it cannot
 * (`world.coverage()`).
 */
export interface C8yCoverage {
  /**
   * `true` if the world answered every request as the platform would: no
   * request was unhandled. A trial with `valid: false` saw at least one
   * made-up answer (a 501) and is not a faithful run.
   */
  valid: boolean
  /**
   * The requests the world could not answer (`world.unhandled`), each with
   * its `kind`. Any of them makes the trial invalid.
   */
  unhandled: C8yUnhandledRequest[]
  /**
   * Requests to a path the platform does not have (404) or with a method the
   * path does not take (405). The world answers them like the platform, so
   * they are the client's mistakes and do not make the trial invalid.
   */
  platformErrors: Array<C8yRequest & { status: 404 | 405 }>
}

/**
 * What a `world.override()` handler gets besides the request.
 */
export interface C8yOverrideContext {
  /**
   * The caller's tenant: the tenant whose data the request works with.
   */
  readonly tenant: string
  /**
   * The caller's user name (Basic auth), if any.
   */
  readonly user: string | undefined
  /**
   * The params the pattern captured: `:name` segments, and `_` for the rest
   * a `**` matched (`{}` for an override without a pattern).
   */
  readonly params: Record<string, string>
  /**
   * The request as the world recorded it, as a copy of its `world.calls`
   * entry taken when first read (changing it changes nothing): the method
   * (after `X-HTTP-METHOD`), the decoded path, the query, the parsed JSON or
   * text body (`undefined` for multipart and binary bodies: read the bytes
   * from the request copy), and the headers with lower-case names. It has
   * no `status` yet. `matchesCall()` matches it like the request.
   */
  readonly call: C8yRequest
  /**
   * The world answering the request: the fork it was sent to, also for an
   * override registered on the base.
   */
  readonly world: World
  /**
   * How many requests this override got in the answering world, this one
   * included: `callCount === 2` is its second request. A fork counts on
   * its own (from 1), and `reset()` starts over.
   */
  readonly callCount: number
  /**
   * Answers the request as if this override did not exist: the next older
   * matching override, else a service or the emulated platform, and returns
   * that answer. What it writes stays written, whatever the handler returns
   * afterwards. The call log keeps one call (the client's), with the status
   * the handler finally returns. Callable once per request; after a reset
   * or restore it answers 503 and changes nothing. A network error below
   * (an older override returned `Response.error()`) comes back as that
   * response, so `return ctx.next()` passes it on.
   */
  next: () => Promise<Response>
}

/**
 * Answers a request instead of the world. The request is a copy whose body
 * can be read. Return a `Response` for full control (status, headers), any
 * other value to answer `200` with it as JSON, or nothing for `204`. Return
 * `Response.error()` to simulate a network failure: the caller's `fetch`
 * rejects with a `TypeError` (the call is recorded with `networkError: true`
 * and keeps the trial valid). Throw `UnsupportedRequestError` to report the
 * request as not emulated (kind `'feature'`); any other exception is a 500
 * of kind `'error'`.
 */
export type C8yOverrideHandler = (request: Request, context: C8yOverrideContext) => unknown
