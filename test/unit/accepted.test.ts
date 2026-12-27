/** A text message that Telegram accepted never comes back as a refusal, driven through the library's own `sendText`. */
import assert from "node:assert/strict"
import { test } from "node:test"
import { tl } from "@mtcute/core"
import { sendText } from "@mtcute/core/methods.js"
import { createAdapter } from "../../src/provider/adapter.ts"
import { requestMiddlewares } from "../../src/provider/client.ts"
import { createConnections } from "../../src/provider/connections.ts"

const PEER = { _: "inputPeerUser", userId: 2100101, accessHash: 1 }

function portOver(later: () => unknown, first: () => unknown = () => ({ _: "updateShortSentMessage", id: 77, date: 1797000000, pts: 1, ptsCount: 1, out: true })) {
  let sends = 0
  const network = async (ctx: { readonly request: { readonly _: string } }): Promise<unknown> => {
    if (ctx.request._ === "messages.sendMessage") {
      sends += 1
      return first()
    }
    return later()
  }
  const chain = requestMiddlewares().reduceRight<(ctx: never) => Promise<unknown>>((next, middleware) => (ctx) => middleware(ctx, next as never) as Promise<unknown>, network as never)
  const library = {
    async call(request: unknown, params: unknown) {
      const answer = (await chain({ request, params, manager: {} } as never)) as { readonly _?: string; readonly errorCode?: number; readonly errorMessage?: string }
      if (answer?._ === "mt_rpc_error") throw new tl.RpcError(answer.errorCode ?? 0, answer.errorMessage as never)
      return answer
    },
    handleClientUpdate: () => undefined,
    timers: { cancel: async () => undefined },
    storage: {
      self: { getCached: () => ({ userId: 1000001, isBot: false }) },
      peers: { getCompleteById: async () => null, getById: async () => PEER, getByUsername: async () => null },
    },
  }
  const client = {
    resolvePeer: async () => PEER,
    sendText: (_peer: unknown, text: string, params: object) => sendText(library as never, PEER as never, text, params),
    destroy: () => undefined,
    onNewMessage: { add: () => undefined, remove: () => undefined },
  }
  const connections = createConnections({
    sessions: async () => ({ session: "synthetic", registration: { id: 1, hash: "0".repeat(32) } }),
    open: () => client as never,
  })
  return { port: createAdapter(connections), sends: () => sends, dispose: () => connections.dispose() }
}

const refused = (code: number, name: string) => () => ({ _: "mt_rpc_error", errorCode: code, errorMessage: name })

test("a message Telegram accepted is answered as sent, whatever the library's later question meets", async () => {
  for (const [label, later] of [
    ["a wait", refused(420, "FLOOD_WAIT_30")],
    ["an unknown person", () => []],
    ["an ended session", refused(401, "AUTH_KEY_UNREGISTERED")],
    ["a refused person", refused(400, "USER_ID_INVALID")],
  ] as const) {
    const held = portOver(later)
    const outcome = await held.port.send("work", { chat: "2100101", text: "hello" }).then((value) => JSON.stringify(value), (error: Error) => `${(error as { code?: string }).code}: ${error.message}`)
    const scheduled = await held.port.schedule("work", { chat: "2100101", text: "hello", sendAt: 1797000000 })
    await held.dispose()
    assert.equal(outcome, '{"id":77,"date":1797000000}', label)
    assert.deepEqual(scheduled, { id: 77, sendAt: 1797000000 }, label)
    assert.equal(held.sends(), 2, "each message is sent once")
  }
})

test("a message Telegram refused stays a definite refusal", async () => {
  const held = portOver(() => [], refused(403, "CHAT_WRITE_FORBIDDEN"))
  await assert.rejects(() => held.port.send("work", { chat: "2100101", text: "hello" }), (error: unknown) => (error as { code?: string }).code === "PERMISSION_DENIED")
  await held.dispose()
})
