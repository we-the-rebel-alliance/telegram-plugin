import assert from "node:assert/strict"
import { test } from "node:test"
import type { AgentLike, PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import type { AccountStorage } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { createTelegramAccountsManager } from "../../src/accounts.ts"
import {
  ACCOUNTS_ADD_OUTPUT,
  ACCOUNTS_REMOVE_OUTPUT,
  accountsAddHandler,
  accountsRemoveHandler,
} from "../../src/handlers/accounts-dynamic.ts"
import { namedForEvents } from "../../src/handlers/shared.ts"
import plugin from "../../src/index.ts"
import { manifest } from "../../src/manifest.ts"
import type { SignInAttempt, TelegramSignIn } from "../../src/provider/sign-in.ts"
import { createTestHost, TEST_PRINCIPAL } from "../support/register.ts"
import { FAKE_REGISTRATION_ONE } from "../support/sign-in.ts"

function validates(schema: JsonSchema, answer: unknown): void {
  const compiled = inlineOutputSchema(schema)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
}

function memoryStorage(): AccountStorage & { readonly data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    get: async (key: string) => data.get(key),
    set: async (key: string, value: unknown) => {
      data.set(key, value)
    },
    data,
  }
}

interface DynamicAuthorizeMethod {
  readonly integrationID: string
  readonly authorize: (answer: unknown) => Promise<{ readonly callback: (code: string) => Promise<unknown> }>
}

function mockDoors(options: Record<string, unknown>, storage?: AccountStorage) {
  const integrations = new Map<string, string>()
  const methodsByIntegration = new Map<string, DynamicAuthorizeMethod>()
  const order: string[] = []
  const agents: { id: string; permissions: PermissionRule[] }[] = [{ id: "build", permissions: [] }]
  const sessions = new Map<string, PermissionRule[]>([["ses_test", [{ action: "*", resource: "*", effect: "allow" }]]])
  let rpcMethods: Record<string, (raw: unknown, call: unknown) => Promise<unknown>> = {}
  let reloads = 0

  const context = {
    app: { version: "2.6.7" },
    principal: TEST_PRINCIPAL,
    options,
    ...(storage === undefined ? {} : { storage }),
    integration: {
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
        status: async () => undefined,
      },
      async reload() {
        order.push("integration.reload")
        reloads += 1
      },
      async transform(
        callback: (editor: {
          update(id: string, change: (integration: { id: string; name: string }) => void): void
          remove(id: string): void
          method: { update(registration: DynamicAuthorizeMethod): void }
        }) => void,
      ) {
        order.push("integration.transform")
        callback({
          update(id, change) {
            const draft = { id, name: "" }
            change(draft)
            integrations.set(id, draft.name)
          },
          remove(id) {
            integrations.delete(id)
            methodsByIntegration.delete(id)
          },
          method: {
            update(registration) {
              methodsByIntegration.set(registration.integrationID, registration)
            },
          },
        })
        return { dispose: async () => undefined }
      },
    },
    mcp: {
      async transform() {
        return { dispose: async () => undefined }
      },
    },
    skill: {
      async transform(callback: (editor: { add(skill: unknown): void }) => void) {
        callback({ add: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    agent: {
      async list() {
        return { data: agents as readonly AgentLike[] }
      },
      async get({ agentID }: { readonly agentID: string }) {
        return { data: { permissions: agents.find((agent) => agent.id === agentID)?.permissions ?? [] } }
      },
      async transform(
        callback: (editor: {
          list(): typeof agents
          update(id: string, change: (agent: { permissions: PermissionRule[] }) => void): void
        }) => void,
      ) {
        order.push("agent.transform")
        callback({
          list: () => agents,
          update(id, change) {
            const agent = agents.find((held) => held.id === id)
            if (agent !== undefined) change(agent)
          },
        })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      async transform(
        callback: (editor: {
          namespace(value: { readonly name: string }): void
          add(tool: { readonly name: string; readonly options?: { readonly permission?: string } }): void
          list(): { readonly id: string; readonly options?: { readonly permission?: string } }[]
          update(id: string, change: (tool: { readonly name: string }) => void): void
        }) => void,
      ) {
        const added: { readonly name: string; readonly options?: { readonly permission?: string } }[] = []
        callback({
          namespace() {},
          add(tool) {
            added.push(tool)
          },
          list() {
            return added.map((tool) => ({
              id: tool.name,
              ...(tool.options === undefined ? {} : { options: tool.options }),
            }))
          },
          update() {},
        })
        return { dispose: async () => added.splice(0) }
      },
    },
    session: {
      async get({ sessionID }: { readonly sessionID: string }) {
        return { agent: "build", permissions: sessions.get(sessionID) ?? [] }
      },
    },
    permission: {
      async hook() {
        return { dispose: async () => undefined }
      },
      async assert() {
        return undefined
      },
      async list() {
        return []
      },
      async reply() {
        return undefined
      },
    },
    rpc: {
      async register(definition: unknown, handlers: unknown) {
        order.push("rpc.register")
        const held = definition as { readonly methods: Record<string, unknown> }
        const table = handlers as Record<string, (raw: unknown, call: unknown) => Promise<unknown>>
        rpcMethods = Object.fromEntries(
          Object.keys(held.methods).flatMap((method) => {
            const handler = table[method]
            return handler === undefined ? [] : [[method, handler] as const]
          }),
        )
        return {
          events: { emit: async () => undefined },
          async dispose() {
            rpcMethods = {}
          },
        }
      },
    },
  }

  const callRpc = async (method: string, input: unknown = {}) => {
    const entry = rpcMethods[method]
    assert.ok(entry !== undefined, `missing RPC handler ${method}`)
    const answer = await entry(
      { sessionID: "ses_test", input },
      {
        signal: new AbortController().signal,
        error(_type: "failed", message: string, data: { readonly code: string; readonly next: string }) {
          return Object.assign(new Error(message), { data })
        },
      },
    )
    if (answer instanceof Error) throw answer
    return answer
  }

  return {
    ctx: context,
    integrations,
    methodsByIntegration,
    order,
    reloads: () => reloads,
    callRpc,
  }
}

async function setupPlugin(context: Record<string, unknown>): Promise<() => Promise<void>> {
  const host = createTestHost()
  try {
    const dispose = await (plugin.setup as unknown as (ctx: never, register: never) => Promise<() => Promise<void>>)(
      context as never,
      host.register as never,
    )
    return async () => {
      try {
        await dispose()
      } finally {
        host.dispose()
      }
    }
  } catch (error) {
    host.dispose()
    throw error
  }
}

test("manifest declares accounts_add and accounts_remove as admin/ask/none", () => {
  assert.deepEqual(manifest.methods["accounts_add"], {
    class: "admin",
    effect: "ask",
    accounts: "none",
  })
  assert.deepEqual(manifest.methods["accounts_remove"], {
    class: "admin",
    effect: "ask",
    accounts: "none",
  })
})

test("unwired dynamic account handlers refuse with INPUT_INVALID", async () => {
  const add = accountsAddHandler()
  const remove = accountsRemoveHandler()
  const dummyCall = {
    sessionID: "ses_test",
    agent: "build",
    messageID: "msg_test",
    id: "call_test",
    signal: new AbortController().signal,
    progress: async () => undefined,
    account: "work",
    bus: { name: "telegram", emit: async () => ({ ok: true as const }) },
    unguardedAgents: async () => ({ ok: true as const, agents: [] }),
    door: "tool" as const,
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  }
  await assert.rejects(() => add.run({}, dummyCall), /INPUT_INVALID:.*not enabled/)
  await assert.rejects(() => remove.run({ alias: "second" }, dummyCall), /INPUT_INVALID:.*not enabled/)
})

test("accounts_add and accounts_remove manage dynamic Telegram aliases live and install rules before sync", async () => {
  const storage = memoryStorage()
  const doors = mockDoors({ accounts: { work: {} }, access: "all" }, storage)
  const dispose = await setupPlugin(doors.ctx as unknown as Record<string, unknown>)
  try {
    const rpcIndex = doors.order.indexOf("rpc.register")
    const agentIndex = doors.order.indexOf("agent.transform")
    const transformIndex = doors.order.indexOf("integration.transform")
    assert.ok(rpcIndex >= 0 && agentIndex >= 0 && transformIndex >= 0, `unexpected setup order: ${doors.order.join(", ")}`)
    assert.ok(rpcIndex < transformIndex, `expected rpc.register before integration.transform: ${doors.order.join(", ")}`)
    assert.ok(agentIndex < transformIndex, `expected agent.transform before integration.transform: ${doors.order.join(", ")}`)

    assert.deepEqual([...doors.integrations.keys()].sort(), ["telegram-work"])

    const added = (await doors.callRpc("accounts_add", {
      alias: "second",
      label: "Second account",
      profile: { access: "read" },
    })) as { alias: string; name: string; addedAt: string; label?: string; problems: string[] }
    validates(ACCOUNTS_ADD_OUTPUT, added)
    assert.equal(added.alias, "second")
    assert.equal(added.name, "telegram-second")
    assert.equal(added.label, "Second account")
    assert.deepEqual([...doors.integrations.keys()].sort(), ["telegram-second", "telegram-work"])

    const generated = (await doors.callRpc("accounts_add", {})) as { alias: string; name: string }
    validates(ACCOUNTS_ADD_OUTPUT, generated)
    assert.match(generated.alias, /^a[0-9a-f]{12}$/)
    assert.equal(generated.name, `telegram-${generated.alias}`)
    assert.deepEqual(
      [...doors.integrations.keys()].sort(),
      [`telegram-${generated.alias}`, "telegram-second", "telegram-work"].sort(),
    )

    const statusAfterAdd = (await doors.callRpc("status", {})) as {
      readonly accounts: ReadonlyArray<{ readonly alias: string }>
    }
    assert.deepEqual(
      statusAfterAdd.accounts.map((entry) => entry.alias),
      ["work", "second", generated.alias],
    )

    // Reject reserved, duplicate, and invalid profiles.
    await assert.rejects(
      () => doors.callRpc("accounts_add", { alias: "default" }),
      (error: { readonly data?: { readonly code?: string } }) => error.data?.code === "INPUT_INVALID",
    )
    await assert.rejects(
      () => doors.callRpc("accounts_add", { alias: "second" }),
      (error: { readonly data?: { readonly code?: string } }) => error.data?.code === "INPUT_INVALID",
    )
    await assert.rejects(
      () => doors.callRpc("accounts_add", { alias: "badprof", profile: { access: "invalid" } }),
      (error: { readonly data?: { readonly code?: string } }) => error.data?.code === "INPUT_INVALID",
    )

    // Reject removing static or unknown accounts.
    await assert.rejects(
      () => doors.callRpc("accounts_remove", { alias: "work" }),
      (error: { readonly data?: { readonly code?: string } }) => error.data?.code === "PERMISSION_DENIED",
    )
    await assert.rejects(
      () => doors.callRpc("accounts_remove", { alias: "missing" }),
      (error: { readonly data?: { readonly code?: string } }) => error.data?.code === "ACCOUNT_UNKNOWN",
    )

    // Remove one dynamic alias and leave siblings intact.
    const removed = (await doors.callRpc("accounts_remove", { alias: "second" })) as {
      alias: string
      name: string
      removed: true
      problems: string[]
    }
    validates(ACCOUNTS_REMOVE_OUTPUT, removed)
    assert.equal(removed.alias, "second")
    assert.equal(removed.name, "telegram-second")
    assert.equal(removed.removed, true)
    assert.deepEqual([...doors.integrations.keys()].sort(), [`telegram-${generated.alias}`, "telegram-work"].sort())

    const statusAfterRemove = (await doors.callRpc("status", {})) as {
      readonly accounts: ReadonlyArray<{ readonly alias: string }>
    }
    assert.deepEqual(
      statusAfterRemove.accounts.map((entry) => entry.alias),
      ["work", generated.alias],
    )
  } finally {
    await dispose()
  }
})

test("cancelAlias ends active and in-flight sign-in attempts only for the removed alias", async () => {
  const storage = memoryStorage()
  const doors = mockDoors({ accounts: { first: {} } }, storage)
  const cancelled: string[] = []
  let beginCount = 0
  const pending: { release?: ((attempt: SignInAttempt) => void) | undefined; cancelled: boolean } = {
    cancelled: false,
  }

  const signIn: TelegramSignIn = {
    async begin() {
      beginCount += 1
      const index = beginCount
      if (index === 3) {
        return new Promise<SignInAttempt>((resolve) => {
          pending.release = resolve
        })
      }
      const id = `attempt-${index}`
      return {
        delivery: "telegram",
        async finish() {
          return {
            session: `session-${id}`,
            user: { id: `100000${index}`, name: `User ${index}` },
          }
        },
        async cancel() {
          cancelled.push(id)
        },
      }
    },
    async signOut() {},
  }

  const manager = createTelegramAccountsManager(
    { ...doors.ctx, storage } as never,
    manifest,
    { accounts: { first: {} } },
    {
      port: signIn,
      later: () => () => undefined,
    },
  )

  try {
    await manager.sync()
    const added = await manager.add({ alias: "second" })
    assert.equal(added.ok, true)

    const firstMethod = doors.methodsByIntegration.get("telegram-first")
    const secondMethod = doors.methodsByIntegration.get("telegram-second")
    assert.ok(firstMethod !== undefined && secondMethod !== undefined)

    const answer = {
      phone: "+12025550100",
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    }
    const firstAuth = await firstMethod.authorize(answer)
    const secondAuth = await secondMethod.authorize(answer)

    // Cancelling "second" ends only its active attempt and leaves "first" working.
    manager.cancelAlias("second")
    assert.deepEqual(cancelled, ["attempt-2"])
    await assert.rejects(() => secondAuth.callback("12345"), /this sign-in attempt has ended/)

    // A pending begin() for "second" is cancelled immediately when it resolves after cancelAlias("second").
    const pendingPromise = secondMethod.authorize(answer)
    for (let turn = 0; turn < 10 && pending.release === undefined; turn += 1) await Promise.resolve()
    const release = pending.release
    assert.ok(release !== undefined)
    manager.cancelAlias("second")
    release({
      delivery: "telegram",
      async finish() {
        return { session: "session-late", user: { id: "1000099", name: "Late User" } }
      },
      async cancel() {
        pending.cancelled = true
      },
    })
    await assert.rejects(() => pendingPromise, /this sign-in attempt has ended/)
    assert.equal(pending.cancelled, true)

    // The sibling attempt for "first" completes cleanly.
    const credential = await firstAuth.callback("12345")
    assert.ok(credential !== undefined)
    assert.deepEqual(cancelled, ["attempt-2"])
  } finally {
    await manager.dispose()
  }
})

test("namedForEvents binds bare ids to the original single static account even after dynamic adds", () => {
  assert.equal(namedForEvents(["-5007"], 2, "work", "-5007", "work"), true)
  assert.equal(namedForEvents(["-5007"], 2, "second", "-5007", "work"), false)
  assert.equal(namedForEvents(["second/-5007"], 2, "second", "-5007", "work"), true)
  assert.equal(namedForEvents(["-5007"], 2, "work", "-5007"), false)
  assert.equal(namedForEvents(["-5007"], 1, "work", "-5007"), true)
})

test("cancelAlias stops authorize() awaiting shared.resolve() before begin()", async () => {
  const storage = memoryStorage()
  let beginCalled = 0
  let releaseResolve: ((value: { registration: typeof FAKE_REGISTRATION_ONE }) => void) | undefined
  const port: TelegramSignIn = {
    async begin() {
      beginCalled += 1
      return {
        delivery: "telegram",
        async finish() {
          return { session: "unused", user: { id: "100001", name: "User" } }
        },
        async cancel() {},
      }
    },
    async signOut() {},
  }
  const shared = {
    expected: () => true,
    resolve: () =>
      new Promise<{ registration: typeof FAKE_REGISTRATION_ONE }>((resolve) => {
        releaseResolve = resolve
      }),
    problems: () => [],
    dispose: () => {},
  }
  const doors = mockDoors({ accounts: { first: {} }, access: "all" }, storage)
  const manager = createTelegramAccountsManager(
    { ...doors.ctx, storage } as never,
    manifest,
    { accounts: { first: {} } },
    { port, shared: shared as never },
  )
  try {
    await manager.sync()
    const first = doors.methodsByIntegration.get("telegram-first")
    assert.ok(first !== undefined)
    const pendingAuth = first.authorize({ phone: "+12025550100" })
    for (let turn = 0; turn < 10 && releaseResolve === undefined; turn += 1) await Promise.resolve()
    assert.ok(releaseResolve !== undefined)
    manager.cancelAlias("first")
    releaseResolve({ registration: FAKE_REGISTRATION_ONE })
    await assert.rejects(() => pendingAuth, /this sign-in attempt has ended/)
    assert.equal(beginCalled, 0)
  } finally {
    await manager.dispose()
  }
})

test("unreadable dynamic storage still registers healthy static accounts and reports the problem", async () => {
  const storage = memoryStorage()
  storage.data.set("accounts.dynamic.v1", { version: 99, accounts: "corrupt" })
  const doors = mockDoors({ accounts: { work: {} }, access: "all" }, storage)
  const dispose = await setupPlugin(doors.ctx as unknown as Record<string, unknown>)
  try {
    assert.deepEqual([...doors.integrations.keys()], ["telegram-work"])
    const status = (await doors.callRpc("status", {})) as { nextStep?: string; state?: string }
    assert.equal(status.state, "error")
    assert.match(status.nextStep ?? "", /dynamic|accounts\.dynamic/i)
  } finally {
    await dispose()
  }
})

test("accounts_add and accounts_remove refuse clearly with INPUT_INVALID when storage is absent", async () => {
  const doors = mockDoors({ accounts: { work: {} }, access: "all" })
  const dispose = await setupPlugin(doors.ctx as unknown as Record<string, unknown>)
  try {
    assert.deepEqual([...doors.integrations.keys()], ["telegram-work"])
    await assert.rejects(
      () => doors.callRpc("accounts_add", { alias: "second" }),
      (error: { readonly message?: string; readonly data?: { readonly code?: string } }) =>
        error.data?.code === "INPUT_INVALID" && /persistent storage/i.test(error.message ?? ""),
    )
    await assert.rejects(
      () => doors.callRpc("accounts_remove", { alias: "second" }),
      (error: { readonly message?: string; readonly data?: { readonly code?: string } }) =>
        error.data?.code === "INPUT_INVALID" && /persistent storage/i.test(error.message ?? ""),
    )
  } finally {
    await dispose()
  }
})
