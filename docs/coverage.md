# The coverage gate

A request the world does not emulate gets a made-up 501, an answer the platform never gives. A trial that got one is not a faithful run: the agent reacted to an invented response. `world.coverage()` tells a harness whether to grade the trial:

```ts
const trial = base.fork({ unsupported: 'platform' })
await runAgent(trial, question)

const { valid, unhandled, platformErrors } = trial.coverage()
if (valid) {
  grade(trial.diff())
} else {
  reportNotFaithful(question, unhandled.map((request) => `${request.kind}: ${request.method} ${request.path}`))
}
```

| Field            | What It Is                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `valid`          | `false` as soon as one request since the last reset was unhandled.                                                                                            |
| `unhandled`      | The requests the world could not answer (`world.unhandled`), each with a `reason` and a `kind`, see below.                                                    |
| `platformErrors` | Requests answered 404 (unknown path, unknown microservice) or 405 (wrong method), like the platform. They are the client's mistakes and keep the trial valid. |

The `kind` of an unhandled request:

- `'endpoint'`: a platform endpoint that the fake does not emulate: one in the OpenAPI spec, or one of the few the public `@c8y/client` package calls that the spec lacks (such as `GET /tenant/security-options/{category}/{key}`). Other paths within the spec's APIs that the spec does not know answer the platform's empty 404 and land in `platformErrors`.
- `'feature'`: an emulated endpoint, but a query parameter or request variant is not emulated. Override handlers and services report this kind with `UnsupportedRequestError` and `ctx.unsupported()`.
- `'outside-spec'`: a path outside the core API and outside `/service/**`, or a default microservice (such as `smartrule`) without a registered service. The platform answers it somehow; the fake cannot know how.
- `'error'`: the fake, an override, or a service handler threw. The world answered 500.

## The 501 answer

The `unsupported` option of `createWorld()` and `fork()` sets the answer:

- `'developer'` (default): a 501 that names the request and the reason, with a hint to answer it with `world.override()`. A wrapper that exposes overrides under its own name sets `overrideHint` (see below).
- `'platform'`: a neutral 501 without hints, for clients that must not notice the fake, such as an agent under evaluation.
- a function `(request, world) => Response`: your own answer.

In every case the request is recorded in `world.unhandled` and passed to `onUnsupported`.

`overrideHint` changes only the call the developer 501 names, for a wrapper with its own override API:

```ts
const world = createWorld({
  overrideHint: (request) => `c8y.override('${request.method} ${request.path}', ...)`,
})
```

When an override handler throws (kind `'error'`), the developer 500 says so and suggests returning a `Response` with the error status instead. Other failures (of the fake or a service handler) answer without that hint.

For one agent turn, or one test on a shared world, read the unhandled requests of a [log window](world.md#log-windows) instead of the whole trial: a turn is valid while `world.unhandledSince(turnStart)` is empty. A request belongs to the turn in which it started, also when it fails after the next turn began:

```ts
import type { C8yLogMark } from 'fake-c8y'

const turns: C8yLogMark[] = []
for (const message of conversation) {
  turns.push(trial.mark())
  await runAgentTurn(trial, message)
}
turns.push(trial.mark())
const invalidTurns = turns.slice(1).map((end, i) => trial.unhandledSince(turns[i]!, end)).filter((unhandled) => unhandled.length > 0)
for (const mark of turns) {
  mark.release()
}
```

Report invalid trials apart from passes and failures, and count them per endpoint: they show where the emulation needs to grow.
