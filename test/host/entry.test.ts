/**
 * The plugin entry point, driven whole: `Plugin.define`'s `setup` from `src/index.ts` registers every method through
 * the contract's `register`, resolves accounts, and reaches the Telegram port.
 *
 * The context stands in for OpenCode's doors: it records the integrations, skills, tools and RPC handlers, and answers a
 * call the way the RPC door does. The providers, handlers, manifest, grant wires and entry point are real.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { readInstalledManifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { fileURLToPath } from "node:url"
import type { PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import type { AgentLike } from "@we-the-rebel-alliance/plugin-contract/access"
import plugin from "../../src/index.ts"
import { version } from "../../src/manifest.ts"
import { wireTelegram } from "../../src/wiring.ts"
import { fakeTelegram } from "../support/fake.ts"
import { runtimeFor } from "../support/handlers.ts"
import { createTestHost, TEST_PRINCIPAL } from "../support/register.ts"
import { FAKE_REGISTRATION_ONE } from "../support/sign-in.ts"
import { manualTiming } from "../support/timing.ts"

/** The far end of the doors: what `setup` registered, and a call that answers the way the RPC door does. */
interface Doors {
  readonly ctx: Record<string, unknown>
  readonly integrations: string[]
  readonly mcpCalls: string[]
  readonly emitted: Array<{ readonly type: string; readonly data: unknown }>
  readonly reloads: number[]
  readonly call: (sessionID: string, method: string, input: unknown) => Promise<unknown>
}

/** A context whose doors record what `setup` installs. */
function doors(): Doors {
  const integrations: string[] = []
  const mcpCalls: string[] = []
  const emitted: Array<{ readonly type: string; readonly data: unknown }> = []
  const reloads: number[] = []
  const agents: { id: string; permissions: PermissionRule[] }[] = [{ id: "build", permissions: [] }]
  const sessions = new Map<string, PermissionRule[]>([["ses_test", [{ action: "*", resource: "*", effect: "allow" }]]])
  let methods: Record<string, (raw: unknown, call: unknown) => Promise<unknown>> = {}

  const context = {
    app: { version: "2.6.7" },
    principal: TEST_PRINCIPAL,
    options: { accounts: { work: {}, personal: {} }, access: "all" },
    integration: {
      async reload() {
        reloads.push(reloads.length)
      },
      transform: async (callback: (editor: { update(id: string, change: (integration: { id: string; name: string }) => void): void; method: { update(registration: unknown): void } }) => void) => {
        callback({
          update(id, change) {
            integrations.push(id)
            change({ id, name: "" })
          },
          method: {
            update() {},
          },
        })
        return { dispose: async () => undefined }
      },
    },
    mcp: {
      transform: async () => {
        mcpCalls.push("transform")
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
      async transform(callback: (editor: { list(): typeof agents; update(id: string, change: (agent: { permissions: PermissionRule[] }) => void): void }) => void) {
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
      async transform(callback: (editor: {
        namespace(value: { readonly name: string }): void
        add(tool: { readonly name: string; readonly options?: { readonly permission?: string } }): void
        list(): { readonly id: string; readonly options?: { readonly permission?: string } }[]
        update(id: string, change: (tool: { readonly name: string }) => void): void
      }) => void) {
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
        const held = definition as { readonly id?: string; readonly methods: Record<string, unknown> }
        const table = handlers as Record<string, (raw: unknown, call: unknown) => Promise<unknown>>
        const id = held.id ?? ""
        methods = Object.fromEntries(
          Object.keys(held.methods).flatMap((method) => {
            const handler = table[method]
            return handler === undefined ? [] : [[method, handler] as const]
          }),
        )
        return {
          events: {
            async emit(name: string, data: unknown) {
              emitted.push({ type: `rpc.${id}.${name}`, data })
            },
          },
          async dispose() {
            methods = {}
          },
        }
      },
    },
  }

  const call = async (sessionID: string, method: string, input: unknown) => {
    const entry = methods[method]
    if (entry === undefined) throw new Error(`setup registered no RPC method ${method}`)
    const answer = await entry({ sessionID, input: input ?? {} }, {
      signal: new AbortController().signal,
      error(_type: "failed", message: string, data: { readonly code: string; readonly next: string }) {
        return Object.assign(new Error(message), { data })
      },
    })
    if (answer instanceof Error) throw answer
    return answer
  }
  return { ctx: context as unknown as Record<string, unknown>, integrations, mcpCalls, emitted, reloads, call }
}

/** The plugin's own `setup`, as the trusted host loader calls it. */
async function setup(context: Record<string, unknown>): Promise<() => Promise<void>> {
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

const read = readInstalledManifest(fileURLToPath(new URL("../..", import.meta.url)), { version })
assert.equal(read.ok, true, read.ok ? "" : read.problems.join("; "))
if (!read.ok) throw new Error("fixtures")
const installed = read.value

/** `package.json` as this checkout has it: the one thing the manifest version has to agree with. */
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { readonly version: string }

test("the manifest version is a plain semver release that matches package.json", () => {
  assert.match(installed.version, /^\d+\.\d+\.\d+$/, "the release uses a plain X.Y.Z version")
  assert.equal(installed.version, "0.0.6")
  assert.equal(installed.version, pkg.version)
  assert.equal(installed.version, version)
})

test("setup registers the integration accounts, starts the plugin and answers status with no session", async () => {
  const host = doors()
  const dispose = await setup(host.ctx)
  try {
    assert.equal(installed.package, "@we-the-rebel-alliance/telegram-plugin")
    assert.deepEqual(host.integrations.sort(), ["telegram-personal", "telegram-work"])
    assert.deepEqual(host.mcpCalls, [], "the plugin must not register an MCP server")

    const status = (await host.call("ses_test", "status", {})) as {
      readonly name: string
      readonly state: string
      readonly nextStep: string | null
      readonly accounts: ReadonlyArray<{ readonly alias: string; readonly state: string; readonly integrationID?: string }>
    }
    assert.equal(status.name, "telegram")
    assert.equal(status.state, "needs_sign_in")
    assert.equal(typeof status.nextStep, "string")
    assert.deepEqual(status.accounts, [
      { alias: "work", state: "needs_sign_in", integrationID: "telegram-work" },
      { alias: "personal", state: "needs_sign_in", integrationID: "telegram-personal" },
    ])

    const listed = (await host.call("ses_test", "accounts_list", {})) as { readonly accounts: readonly unknown[] }
    assert.deepEqual(listed.accounts, [])
  } finally {
    await dispose()
  }
})

test("account resolution through the real register: missing and unknown aliases are refused", async () => {
  const host = doors()
  const dispose = await setup(host.ctx)
  try {
    await assert.rejects(
      () => host.call("ses_test", "probe", {}),
      (error: unknown) => {
        const held = error as { readonly message?: string; readonly data?: { readonly code?: string } }
        assert.equal(held.data?.code, "ACCOUNT_REQUIRED")
        assert.match(String(held.message), /work, personal/)
        return true
      },
    )
    await assert.rejects(
      () => host.call("ses_test", "probe", { account: "nobodyhere" }),
      (error: unknown) => {
        const held = error as { readonly message?: string; readonly data?: { readonly code?: string } }
        assert.equal(held.data?.code, "ACCOUNT_UNKNOWN")
        assert.match(String(held.message), /work, personal/)
        return true
      },
    )
    await assert.rejects(
      () => host.call("ses_test", "probe", { account: "work" }),
      (error: unknown) => {
        const held = error as { readonly message?: string; readonly data?: { readonly code?: string } }
        assert.equal(held.data?.code, "NEEDS_SIGN_IN")
        assert.match(String(held.message), /telegram-work/)
        return true
      },
    )
  } finally {
    await dispose()
  }
})

test("each new read resolves an unknown alias and a missing alias through the real register", async () => {
  const host = doors()
  const dispose = await setup(host.ctx)
  try {
    const inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
      chats_list: {},
      folders_list: {},
      chat_read: { chat: "2000101" },
      search: { query: "code" },
      events_list: { scope: { chats: ["2000101"] } },
      thread_read: { chat: "2000101", message: 2 },
      plan_send: { to: "2000101", text: "Hello" },
      plan_reply: { chat: "2000101", message: 10, text: "Hello" },
      plan_edit: { chat: "2000101", message: 10, text: "Hello" },
      plan_delete: { chat: "2000101", message: 10 },
      plan_mark_read: { chat: "2000101" },
      plan_draft: { chat: "2000101", text: "Hello" },
      plan_note: { text: "Hello" },
      plan_react: { chat: "2000101", message: 10, emoji: "👍" },
      plan_schedule: { to: "2000101", text: "Hello", at: "2027-01-05T09:00:00Z" },
      scheduled_list: { chat: "2000101" },
      plan_schedule_cancel: { chat: "2000101", scheduled: 1 },
      plan_poll: { to: "2000101", question: "Which day works?", options: ["Tuesday", "Thursday"] },
      poll_read: { chat: "2000101", message: 2 },
      plan_invite: { chat: "-4000303", user: "2000101" },
      direct_list: { since: "2026-11-18T00:00:00Z" },
      mentions_list: { since: "2026-11-18T00:00:00Z" },
      saved_list: { since: "2026-11-18T00:00:00Z" },
      chats_snapshot: {},
      inbox_snapshot: {},
      folders_snapshot: {},
      scheduled_snapshot: {},
      file_read: { chat: "2000101", message: 2 },
      plan_forward: { from_chat: "2000101", message: 2, to: "2100101" },
      plan_pin: { chat: "2000101", message: 2 },
      plan_unpin: { chat: "2000101", message: 2 },
      plan_archive: { chat: "2000101", archived: true },
      plan_poll_close: { chat: "2000101", message: 2 },
      plan_file_export: { chat: "2000101", message: 2 },
    }
    for (const [method, input] of Object.entries(inputs)) {
      await assert.rejects(
        () => host.call("ses_test", method, { ...input, account: "nobodyhere" }),
        (error: unknown) => {
          const held = error as { readonly message?: string; readonly data?: { readonly code?: string } }
          assert.equal(held.data?.code, "ACCOUNT_UNKNOWN", method)
          assert.match(String(held.message), /work, personal/, method)
          return true
        },
      )
      await assert.rejects(
        () => host.call("ses_test", method, input),
        (error: unknown) => {
          const held = error as { readonly message?: string; readonly data?: { readonly code?: string } }
          assert.equal(held.data?.code, "ACCOUNT_REQUIRED", method)
          assert.match(String(held.message), /work, personal/, method)
          return true
        },
      )
    }
  } finally {
    await dispose()
  }
})

test("all eighteen plans and commits are registered through the real setup", async () => {
  const host = doors()
  const dispose = await setup(host.ctx)
  try {
    for (const method of [
      "commit_send",
      "commit_reply",
      "commit_edit",
      "commit_delete",
      "commit_mark_read",
      "commit_draft",
      "commit_note",
      "commit_react",
      "commit_schedule",
      "commit_schedule_cancel",
      "commit_poll",
      "commit_invite",
      "commit_forward",
      "commit_pin",
      "commit_unpin",
      "commit_archive",
      "commit_poll_close",
      "commit_file_export",
    ] as const) {
      await assert.rejects(
        () => host.call("ses_test", method, { planId: "plan_nobody_made" }),
        (error: unknown) => {
          const held = error as { readonly message?: string; readonly data?: { readonly code?: string } }
          assert.equal(held.data?.code, "PLAN_INVALID", method)
          return true
        },
      )
    }
  } finally {
    await dispose()
  }
})

test("a broker answer during setup reloads the integration once after setup and not after dispose", async () => {
  const symbol = Symbol.for("opencode.plugin.connectorToken")
  const holder = globalThis as unknown as Record<symbol, unknown>
  const previous = {
    id: process.env["TELEGRAM_API_ID"],
    hash: process.env["TELEGRAM_API_HASH"],
    url: process.env["OPENCODE_CONNECTOR_TOKEN_URL"],
  }
  delete process.env["TELEGRAM_API_ID"]
  delete process.env["TELEGRAM_API_HASH"]
  delete process.env["OPENCODE_CONNECTOR_TOKEN_URL"]
  const host = doors()
  let releaseSkill: (() => void) | undefined
  const skillGate = new Promise<void>((resolve) => {
    releaseSkill = resolve
  })
  let skillCalled = false
  const skill = host.ctx["skill"] as {
    transform: (callback: (editor: { add(skill: unknown): void }) => void) => Promise<unknown>
  }
  const transform = skill.transform
  skill.transform = async (callback) => {
    skillCalled = true
    await skillGate
    return transform(callback)
  }
  let bridgeCalled = false
  holder[symbol] = async () => {
    bridgeCalled = true
    return JSON.stringify({ id: FAKE_REGISTRATION_ONE.id, hash: FAKE_REGISTRATION_ONE.hash })
  }
  let dispose: (() => Promise<void>) | undefined
  try {
    const pending = setup(host.ctx)
    for (let turn = 0; turn < 1000 && (!skillCalled || !bridgeCalled); turn += 1) await Promise.resolve()
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(skillCalled, true)
    assert.equal(bridgeCalled, true)
    assert.equal(host.reloads.length, 0)
    const release = releaseSkill
    assert.ok(release !== undefined)
    release()
    dispose = await pending
    assert.equal(host.reloads.length, 1)
    await dispose()
    dispose = undefined
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(host.reloads.length, 1)
  } finally {
    releaseSkill?.()
    await dispose?.()
    delete holder[symbol]
    for (const [name, value] of [
      ["TELEGRAM_API_ID", previous.id],
      ["TELEGRAM_API_HASH", previous.hash],
      ["OPENCODE_CONNECTOR_TOKEN_URL", previous.url],
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test("setup disposes wired registration, account registration, telegram provider, and shared registration if a later setup step throws", async () => {
  const host = doors()
  const registeredAuthorize: Array<(answer: unknown) => Promise<unknown>> = []
  const integration = host.ctx["integration"] as {
    transform: (callback: (editor: { update(id: string, change: (integration: { id: string; name: string }) => void): void; method: { update(registration: { authorize?: (answer: unknown) => Promise<unknown> }): void } }) => void) => Promise<unknown>
  }
  const originalIntegration = integration.transform
  integration.transform = async (callback) =>
    originalIntegration((editor) =>
      callback({
        update: editor.update,
        method: {
          update(registration) {
            if (registration.authorize !== undefined) registeredAuthorize.push(registration.authorize)
            editor.method.update(registration)
          },
        },
      }),
    )
  let rpcDisposed = false
  const rpc = host.ctx["rpc"] as {
    register: (definition: unknown, handlers: unknown) => Promise<{ events: unknown; dispose: () => Promise<void> }>
  }
  const originalRpcRegister = rpc.register
  rpc.register = async (definition, handlers) => {
    const reg = await originalRpcRegister(definition, handlers)
    return {
      events: reg.events,
      async dispose() {
        rpcDisposed = true
        await reg.dispose()
      },
    }
  }
  const skill = host.ctx["skill"] as {
    transform: (callback: (editor: { add(skill: unknown): void }) => void) => Promise<unknown>
  }
  skill.transform = async () => {
    throw new Error("boom in skill registration")
  }
  await assert.rejects(() => setup(host.ctx), /boom in skill registration/)
  assert.equal(rpcDisposed, true)
  assert.ok(registeredAuthorize.length > 0)
  await assert.rejects(() => registeredAuthorize[0]!({ phone: "+12025550100" }), /this sign-in attempt has ended/)
})

test("a fake arrival through the shared wiring emits rpc.telegram.changed and dispose stops the watch", async () => {
  const host = doors()
  const fake = fakeTelegram()
  const timing = manualTiming()
  const registration = createTestHost()
  const wired = await wireTelegram(host.ctx as never, runtimeFor(undefined, { provider: fake }), {}, timing.timing, registration.register)
  try {
    const answer = await host.call("ses_test", "chats_list", { account: "work" })
    assert.ok(answer !== undefined)
    assert.equal(fake.calls.filter((call) => call.method === "watch").length, 1)
    assert.equal(host.emitted.length, 0)

    fake.arrive("work", {
      chatId: "-1000000700000001",
      text: "A distinctive arrival",
      from: { id: "2000101", name: "Kai Example" },
    })
    timing.tick(1999)
    assert.equal(host.emitted.length, 0)
    timing.tick(1)
    assert.deepEqual(host.emitted, [
      {
        type: "rpc.telegram.changed",
        data: { capability: "telegram.chats", account: "work", reason: "message" },
      },
    ])
    fake.arrive("work", {
      chatId: "-1000000700000001",
      text: "Pending before dispose",
      from: { id: "2000101", name: "Kai Example" },
    })
    timing.tick(1999)
    assert.equal(host.emitted.length, 1)
  } finally {
    try {
      await wired.dispose()
    } finally {
      registration.dispose()
    }
  }
  assert.equal(fake.calls.filter((call) => call.method === "unwatch").length, 1)
  fake.arrive("work", {
    chatId: "-1000000700000001",
    text: "After dispose",
    from: { id: "2000101", name: "Kai Example" },
  })
  timing.tick(5000)
  assert.equal(host.emitted.length, 1)
  await assert.rejects(
    () => host.call("ses_test", "chats_list", { account: "work" }),
    /setup registered no RPC method chats_list/,
  )
})
