/**
 * The plugin entry point, driven whole: `Plugin.define`'s `setup` from `src/index.ts` registers a grant verifier.
 *
 * The other tests build a context and call `register` themselves, which proves the handlers but not the wiring. This
 * one calls `setup`, exactly as OpenCode does, with a host that publishes its action key and keeps durable storage, and
 * then drives a preview and a granted commit through `act`. If `setup` stops passing `grantWiring(context, packageName)`
 * to `register`, the commit fails with `GRANT_INVALID` and this test is red.
 *
 * The context stands in for OpenCode's doors: it records the tools, the RPC handlers and the agents, and answers an ask
 * the way the host does. The providers, handlers, manifest, grant wires, plan store, skills and entry point are real.
 */
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { AgentLike, PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { act, type ActHost } from "@we-the-rebel-alliance/plugin-contract/act"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { readInstalledManifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import plugin from "../../src/index.ts"
import { ACTION_KEY } from "../../src/grants.ts"

const ACCOUNT = "work"
const CONSUMER = "consumer:entry-test"
// The entry point wires the verifier with the real clock, as a host does, so a grant is signed against real time.
const NOW = Math.floor(Date.now() / 1000)
const RULES: readonly PermissionRule[] = [{ action: "*", resource: "*", effect: "allow" }]

/** The far end of the doors: what `setup` registered, and a call that answers the way the RPC door does. */
interface Doors {
  readonly ctx: Record<string, unknown>
  readonly call: (sessionID: string, method: string, input: unknown, grant?: { readonly grant: string; readonly consumer: string }) => Promise<unknown>
}

/** A context whose doors record what `setup` installs, and whose storage is a durable ledger this test can read. */
function doors(): Doors {
  const agents: { id: string; permissions: PermissionRule[] }[] = [{ id: "build", permissions: [] }]
  const sessions = new Map<string, PermissionRule[]>([["ses_test", [...RULES]]])
  const storage = new Map<string, unknown>()
  let methods: Record<string, (raw: unknown, call: unknown) => Promise<unknown>> = {}

  const context = {
    app: { version: "2.5.1" },
    options: { accounts: { [ACCOUNT]: {}, personal: {} }, access: "all" },
    // OpenCode keeps a plugin's durable state here; the grant verifier reads it for its single-use ledger.
    storage: {
      async get(key: string) {
        return storage.get(key)
      },
      async set(key: string, value: unknown) {
        storage.set(key, value)
      },
      async remove(key: string) {
        storage.delete(key)
      },
      async scan() {
        return { entries: [...storage].map(([key, value]) => ({ key, value })) }
      },
    },
    integration: { transform: async () => ({ dispose: async () => undefined }) },
    mcp: { transform: async () => ({ dispose: async () => undefined }) },
    skill: {
      async transform(callback: (editor: { add(skill: unknown): void }) => void) {
        const added: unknown[] = []
        callback({ add: (skill) => added.push(skill) })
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
      async transform(callback: (editor: { namespace(value: { readonly name: string }): void; add(tool: { readonly name: string }): void }) => void) {
        const added: string[] = []
        callback({
          namespace() {},
          add(tool) {
            added.push(tool.name)
          },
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
        const held = definition as { readonly methods: Record<string, unknown> }
        const table = handlers as Record<string, (raw: unknown, call: unknown) => Promise<unknown>>
        methods = Object.fromEntries(
          Object.keys(held.methods).flatMap((method) => {
            const handler = table[method]
            return handler === undefined ? [] : [[method, handler] as const]
          }),
        )
        return {
          events: [],
          async dispose() {
            methods = {}
          },
        }
      },
    },
  }

  // The envelope is `{ sessionID, input }`, and a commit adds `{ grant, consumer }` beside them.
  const call = async (sessionID: string, method: string, input: unknown, grant?: { readonly grant: string; readonly consumer: string }) => {
    const entry = methods[method]
    if (entry === undefined) throw new Error(`setup registered no RPC method ${method}`)
    const answer = await entry({ sessionID, input: input ?? {}, ...(grant === undefined ? {} : grant) }, {
      signal: new AbortController().signal,
      error(_type: "failed", message: string, data: { readonly code: string; readonly next: string }) {
        return Object.assign(new Error(message), { data })
      },
    })
    if (answer instanceof Error) throw answer
    return answer
  }
  return { ctx: context as unknown as Record<string, unknown>, call }
}

/** The plugin's own `setup`, as OpenCode calls it. */
async function setup(context: Record<string, unknown>): Promise<() => Promise<void>> {
  const dispose = await plugin.setup(context as never)
  return dispose as () => Promise<void>
}

const read = readInstalledManifest(fileURLToPath(new URL("../..", import.meta.url)), { version: "0.0.0" })
assert.equal(read.ok, true, read.ok ? "" : read.problems.join("; "))
if (!read.ok) throw new Error("fixtures")
const installed = read.value

test("the entry point's setup wires the grant verifier, so act previews and commits through it", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const published = { kid: "host_test", publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }
  Object.defineProperty(globalThis, ACTION_KEY, { value: published, configurable: true, writable: true })
  try {
    const host = doors()
    // The real entry point: `Plugin.define({ id, setup })`. Nothing below calls `register` itself.
    const dispose = await setup(host.ctx)
    try {
      let grants = 0
      const actHost: ActHost = {
        async openSession() {
          return { sessionID: "ses_test", close: async () => undefined }
        },
        async status() {
          return host.call("ses_test", "status", {})
        },
        async call({ method, sessionID, input, grant, consumer }: { readonly method: string; readonly sessionID: string; readonly input: Readonly<Record<string, unknown>>; readonly grant?: string; readonly consumer?: string }) {
          return host.call(sessionID, method, input, grant === undefined ? undefined : { grant, consumer: consumer ?? CONSUMER })
        },
      }
      const actId = "telegram.messages.send"
      const grant = { consumer: CONSUMER, action: actId, account: ACCOUNT, manifestHash: installed.hash }

      // 1. The preview, which writes nothing.
      const preview = await act(actHost, { installed, action: actId, grant, consumer: CONSUMER, phase: "preview", input: { channel: "C1", text: "Through the entry point." } })
      if (!preview.ok) throw new Error(`the preview was refused: ${preview.failure.message}`)
      if (preview.phase !== "preview") throw new Error("act answered a commit for a preview")
      assert.equal(preview.preview.method, "send_message")
      assert.equal(preview.preview.trust, "untrusted")
      const planned = preview.preview.output as { readonly text?: string }
      assert.equal(planned.text, "Through the entry point.")

      // 2. The person confirms, and the commit runs with the grant `setup` gave `register` a verifier to check.
      grants += 1
      const grantToken = signGrant({
        key: privateKey,
        kid: "host_test",
        audience: installed.package,
        consumer: CONSUMER,
        capability: "telegram.send_message",
        account: ACCOUNT,
        scope: {},
        act: actId,
        input: { planId: preview.preview.planId },
        manifest: installed.hash,
        iat: NOW,
        exp: NOW + 60,
        jti: `entry_send_${grants}`,
        cfm: true,
      })
      const committed = await act(actHost, { installed, action: actId, grant, consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken })
      if (!committed.ok) throw new Error(`the commit was refused: ${committed.failure.message}`)
      if (committed.phase !== "commit") throw new Error("act answered a preview for a commit")
      assert.equal(committed.result.trust, "untrusted")
      const output = committed.result.output as { readonly account?: string; readonly text?: string; readonly message_id?: string }
      assert.equal(output.account, ACCOUNT)
      assert.equal(output.text, "Through the entry point.")
      assert.match(String(output.message_id), /\S/)

      // 3. The commit wrote exactly that message, and the next page reads it.
      const page = (await host.call("ses_test", "events_list", { source: "messages", account: ACCOUNT, since: "2026-11-01T00:00:00.000Z" })) as {
        readonly events: ReadonlyArray<{ readonly external_id: string; readonly text?: string }>
      }
      const written = page.events.filter((event) => event.external_id === output.message_id)
      assert.equal(written.length, 1, "the commit's message is not in the feed")
      assert.equal(written[0]?.text, "Through the entry point.")
    } finally {
      await dispose()
    }
  } finally {
    delete (globalThis as Record<PropertyKey, unknown>)[ACTION_KEY]
  }
})
