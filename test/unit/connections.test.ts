import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { LibraryClient } from "../../src/provider/client.ts"
import { createConnections } from "../../src/provider/connections.ts"
import type { StoredSession, TelegramRegistration } from "../../src/provider/sign-in.ts"
import { needsSignIn, noRegistration, shuttingDown } from "../../src/provider/telegram.ts"

const REGISTRATION: TelegramRegistration = { id: 1, hash: "0".repeat(32) }

interface Stub {
  readonly client: LibraryClient
  readonly destroyed: () => number
  emit(message: unknown): void
  listenerCount(): number
}

function stubClient(): Stub {
  const listeners = new Set<(message: never) => void>()
  let destroyed = 0
  const client = {
    onNewMessage: {
      add(listener: (message: never) => void) {
        listeners.add(listener)
      },
      remove(listener: (message: never) => void) {
        listeners.delete(listener)
      },
      emit(value: never) {
        for (const listener of [...listeners]) listener(value)
      },
    },
    async destroy() {
      destroyed += 1
    },
  }
  return {
    client: client as unknown as LibraryClient,
    destroyed: () => destroyed,
    emit(message: unknown) {
      client.onNewMessage.emit(message as never)
    },
    listenerCount: () => listeners.size,
  }
}

function rpcRefusal(code: number, text: string): Error {
  return Object.assign(new Error("private connection error"), { code, text })
}

async function rejectsWith(action: () => Promise<unknown>, expected: SourceError): Promise<void> {
  let caught: unknown
  try {
    await action()
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof SourceError, `expected ${expected.code}, got ${String(caught)}`)
  assert.equal(caught.code, expected.code)
  assert.equal(caught.what, expected.what)
  assert.equal(caught.next, expected.next)
}

test("connections refuse a missing session and open from the exact stored session and registration", async () => {
  const opened: Array<{ readonly registration: TelegramRegistration; readonly session: string | undefined; readonly alias?: string }> = []
  const created = stubClient()
  const stored: Record<string, StoredSession> = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  const connections = createConnections({
    sessions: async (alias) => stored[alias],
    open: async (registration, session, alias) => {
      opened.push({ registration, session, ...(alias === undefined ? {} : { alias }) })
      return created.client
    },
  })
  try {
    await rejectsWith(() => connections.use("personal", undefined, async () => 1), needsSignIn("personal"))
    assert.equal(opened.length, 0)
    const one = await connections.use("work", undefined, async (client) => client)
    const two = await connections.use("work", undefined, async (client) => client)
    assert.equal(one, created.client)
    assert.equal(two, created.client)
    assert.equal(opened.length, 1)
    assert.deepEqual(opened[0], { registration: REGISTRATION, session: "fake-session-1", alias: "work" })
  } finally {
    await connections.dispose()
  }
})

test("connections share one open promise when two calls open the same session at once", async () => {
  let release: (client: LibraryClient) => void = () => undefined
  const created = stubClient()
  let opens = 0
  const connections = createConnections({
    sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
    open: () => {
      opens += 1
      return new Promise<LibraryClient>((resolve) => {
        release = resolve
      })
    },
  })
  try {
    const first = connections.use("work", undefined, async (client) => client)
    const second = connections.use("work", undefined, async (client) => client)
    await Promise.resolve()
    assert.equal(opens, 1)
    release(created.client)
    assert.equal(await first, created.client)
    assert.equal(await second, created.client)
    assert.equal(opens, 1)
  } finally {
    await connections.dispose()
  }
})

test("connections close a stale client on a changed or removed session and refuse a missing shared registration", async () => {
  const stored: Record<string, StoredSession> = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  const clients: Stub[] = []
  const opened: Array<string | undefined> = []
  const connections = createConnections({
    sessions: async (alias) => stored[alias],
    open: async (_registration, session) => {
      opened.push(session)
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  try {
    await connections.use("work", undefined, async () => undefined)
    stored["work"] = { session: "fake-session-2", registration: REGISTRATION }
    await connections.use("work", undefined, async () => undefined)
    assert.deepEqual(opened, ["fake-session-1", "fake-session-2"])
    assert.equal(clients[0]?.destroyed(), 1)
    assert.equal(clients[1]?.destroyed(), 0)
    delete stored["work"]
    await rejectsWith(() => connections.use("work", undefined, async () => undefined), needsSignIn("work"))
    assert.equal(clients[1]?.destroyed(), 1)
  } finally {
    await connections.dispose()
  }
  const missing = createConnections({
    sessions: async () => ({ session: "fake-session-1" }),
    open: () => stubClient().client,
  })
  try {
    await rejectsWith(() => missing.use("work", undefined, async () => undefined), noRegistration("work"))
  } finally {
    await missing.dispose()
  }
})

test("connections close and forget an auth-gone client, call ended once and refuse needs sign in", async () => {
  const clients: Stub[] = []
  let ended = 0
  let opens = 0
  const connections = createConnections({
    sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
    ended: () => {
      ended += 1
    },
    open: () => {
      opens += 1
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  try {
    await rejectsWith(
      () =>
        connections.use("work", undefined, async () => {
          throw rpcRefusal(401, "AUTH_KEY_UNREGISTERED")
        }),
      needsSignIn("work"),
    )
    assert.equal(clients[0]?.destroyed(), 1)
    assert.equal(ended, 1)
    await rejectsWith(() => connections.use("work", undefined, async () => undefined), needsSignIn("work"))
    assert.equal(ended, 1)
    assert.equal(opens, 1)
  } finally {
    await connections.dispose()
  }
  const other = createConnections({
    sessions: async () => ({ session: "fake-session-2", registration: REGISTRATION }),
    open: () => stubClient().client,
  })
  try {
    await rejectsWith(
      () =>
        other.use("work", undefined, async () => {
          throw rpcRefusal(406, "SESSION_REVOKED")
        }),
      needsSignIn("work"),
    )
  } finally {
    await other.dispose()
  }
})

test("watch listeners survive a session change and detach on stop and dispose", async () => {
  const stored: Record<string, StoredSession> = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  const clients: Stub[] = []
  const connections = createConnections({
    sessions: async (alias) => stored[alias],
    open: () => {
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  try {
    const notes: unknown[] = []
    const stop = await connections.watch("work", (message) => notes.push(message))
    assert.equal(clients[0]?.listenerCount(), 1)
    clients[0]?.emit({ id: "old" })
    stored["work"] = { session: "fake-session-2", registration: REGISTRATION }
    await connections.use("work", undefined, async () => undefined)
    assert.equal(clients[0]?.destroyed(), 1)
    assert.equal(clients[0]?.listenerCount(), 0)
    assert.equal(clients[1]?.listenerCount(), 1)
    clients[1]?.emit({ id: "new" })
    assert.deepEqual(notes, [{ id: "old" }, { id: "new" }])
    stop()
    stop()
    assert.equal(clients[1]?.listenerCount(), 0)
  } finally {
    await connections.dispose()
  }
})

test("dispose closes every client, clears listeners, is idempotent and refuses later calls", async () => {
  const clients: Stub[] = []
  const connections = createConnections({
    sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
    open: () => {
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  await connections.watch("work", () => undefined)
  await connections.dispose()
  assert.equal(clients[0]?.destroyed(), 1)
  assert.equal(clients[0]?.listenerCount(), 0)
  await connections.dispose()
  assert.equal(clients[0]?.destroyed(), 1)
  await rejectsWith(() => connections.use("work", undefined, async () => undefined), shuttingDown())
  assert.equal(shuttingDown().what, "the plugin is shutting down")
  assert.equal(shuttingDown().next, "Try again after OpenCode restarts the plugin.")
})

test("closeSession closes only the cached client using that session", async () => {
  const sessions = new Map<string, StoredSession>([
    ["work", { session: "fake-session-1", registration: REGISTRATION }],
    ["personal", { session: "fake-session-2", registration: REGISTRATION }],
  ])
  const clients: Stub[] = []
  const connections = createConnections({
    sessions: async (alias) => sessions.get(alias),
    open: () => {
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  try {
    await connections.use("work", undefined, async () => undefined)
    await connections.use("personal", undefined, async () => undefined)
    await connections.closeSession("fake-session-1")
    assert.equal(clients[0]?.destroyed(), 1)
    assert.equal(clients[1]?.destroyed(), 0)
  } finally {
    await connections.dispose()
  }
})
