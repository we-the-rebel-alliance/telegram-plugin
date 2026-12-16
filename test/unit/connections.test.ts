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
  updatesStarted(): number
  updatesStopped(): number
  updatesRunning(): boolean
}

function stubClient(options: { readonly startUpdatesLoop?: () => Promise<void> | void } = {}): Stub {
  const listeners = new Set<(message: never) => void>()
  let destroyed = 0
  let started = 0
  let stopped = 0
  let running = false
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
    async startUpdatesLoop() {
      started += 1
      await options.startUpdatesLoop?.()
      running = true
    },
    async stopUpdatesLoop() {
      stopped += 1
      running = false
    },
    async destroy() {
      destroyed += 1
      running = false
    },
  }
  return {
    client: client as unknown as LibraryClient,
    destroyed: () => destroyed,
    emit(message: unknown) {
      client.onNewMessage.emit(message as never)
    },
    listenerCount: () => listeners.size,
    updatesStarted: () => started,
    updatesStopped: () => stopped,
    updatesRunning: () => running,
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

test("each listed session-gone name ends the session once and an unknown 401 does not", async () => {
  for (const [name, code] of [
    ["AUTH_KEY_UNREGISTERED", 401],
    ["AUTH_KEY_INVALID", 401],
    ["AUTH_KEY_PERM_EMPTY", 401],
    ["SESSION_REVOKED", 401],
    ["SESSION_EXPIRED", 401],
    ["USER_DEACTIVATED", 401],
    ["USER_DEACTIVATED_BAN", 401],
    ["AUTH_KEY_DUPLICATED", 406],
  ] as const) {
    let ended = 0
    let opens = 0
    const stub = stubClient()
    const connections = createConnections({
      sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
      ended: () => {
        ended += 1
      },
      open: () => {
        opens += 1
        return stub.client
      },
    })
    try {
      await rejectsWith(
        () =>
          connections.use("work", undefined, async () => {
            throw rpcRefusal(code, name)
          }),
        needsSignIn("work"),
      )
      assert.equal(ended, 1, name)
      assert.equal(stub.destroyed(), 1, name)
      await rejectsWith(() => connections.use("work", undefined, async () => undefined), needsSignIn("work"))
      assert.equal(ended, 1, name)
      assert.equal(opens, 1, name)
    } finally {
      await connections.dispose()
    }
  }

  let ended = 0
  let opens = 0
  const stub = stubClient()
  const connections = createConnections({
    sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
    ended: () => {
      ended += 1
    },
    open: () => {
      opens += 1
      return stub.client
    },
  })
  try {
    let caught: unknown
    try {
      await connections.use("work", undefined, async () => {
        throw rpcRefusal(401, "SOMETHING_ELSE")
      })
    } catch (error) {
      caught = error
    }
    assert.equal((caught as { readonly text?: unknown } | undefined)?.text, "SOMETHING_ELSE")
    assert.equal(ended, 0)
    assert.equal(stub.destroyed(), 0)
    await connections.use("work", undefined, async () => undefined)
    assert.equal(opens, 1)
  } finally {
    await connections.dispose()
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

test("watch starts the updates loop once for the first watcher and stops it when the last watcher goes", async () => {
  const clients: Stub[] = []
  const connections = createConnections({
    sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
    open: () => {
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  try {
    await connections.use("work", undefined, async () => undefined)
    assert.equal(clients[0]?.updatesStarted(), 0)
    assert.equal(clients[0]?.updatesRunning(), false)
    const stopOne = await connections.watch("work", () => undefined)
    assert.equal(clients[0]?.updatesStarted(), 1)
    assert.equal(clients[0]?.updatesRunning(), true)
    const stopTwo = await connections.watch("work", () => undefined)
    assert.equal(clients[0]?.updatesStarted(), 1)
    assert.equal(clients[0]?.listenerCount(), 2)
    stopOne()
    assert.equal(clients[0]?.updatesStopped(), 0)
    assert.equal(clients[0]?.updatesRunning(), true)
    stopTwo()
    assert.equal(clients[0]?.updatesStopped(), 1)
    assert.equal(clients[0]?.updatesRunning(), false)
    assert.equal(clients[0]?.listenerCount(), 0)
  } finally {
    await connections.dispose()
  }
})

test("a failed updates loop on a replacement client is retried on the next successful port call while watchers exist", async () => {
  const stored: Record<string, StoredSession> = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  const clients: Stub[] = []
  let replacementStarts = 0
  const connections = createConnections({
    sessions: async (alias) => stored[alias],
    open: () => {
      const index = clients.length
      const next = stubClient({
        startUpdatesLoop: () => {
          if (index === 1) {
            replacementStarts += 1
            if (replacementStarts === 1) throw new Error("updates loop failed")
          }
        },
      })
      clients.push(next)
      return next.client
    },
  })
  try {
    const stop = await connections.watch("work", () => undefined)
    assert.equal(clients[0]?.updatesRunning(), true)
    stored["work"] = { session: "fake-session-2", registration: REGISTRATION }
    await connections.use("work", undefined, async () => undefined)
    for (let turn = 0; turn < 20 && clients[1]?.updatesStarted() !== 1; turn += 1) await Promise.resolve()
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(clients[1]?.updatesStarted(), 1)
    assert.equal(clients[1]?.updatesRunning(), false)
    await connections.use("work", undefined, async () => undefined)
    for (let turn = 0; turn < 50 && clients[1]?.updatesRunning() !== true; turn += 1) await Promise.resolve()
    assert.equal(clients[1]?.updatesStarted(), 2)
    assert.equal(clients[1]?.updatesRunning(), true)
    stop()
  } finally {
    await connections.dispose()
  }
})

test("a startUpdatesLoop that settles after replacement stops the loop on the old client", async () => {
  const stored: Record<string, StoredSession> = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  const clients: Stub[] = []
  let releaseOldStart: (() => void) | undefined
  const connections = createConnections({
    sessions: async (alias) => stored[alias],
    open: () => {
      const index = clients.length
      const next = stubClient(
        index === 0
          ? {
              startUpdatesLoop: () =>
                new Promise<void>((resolve) => {
                  releaseOldStart = resolve
                }),
            }
          : {},
      )
      clients.push(next)
      return next.client
    },
  })
  try {
    const watching = connections.watch("work", () => undefined)
    for (let turn = 0; turn < 50 && releaseOldStart === undefined; turn += 1) await Promise.resolve()
    assert.equal(clients[0]?.updatesStarted(), 1)
    assert.ok(releaseOldStart !== undefined)
    stored["work"] = { session: "fake-session-2", registration: REGISTRATION }
    await connections.use("work", undefined, async () => undefined)
    assert.equal(clients[0]?.destroyed(), 1)
    assert.equal(clients[1]?.updatesStarted(), 1)
    assert.equal(clients[1]?.updatesRunning(), true)
    const release = releaseOldStart
    release()
    for (let turn = 0; turn < 100 && (clients[0]?.updatesStopped() ?? 0) < 2; turn += 1) await Promise.resolve()
    assert.ok((clients[0]?.updatesStopped() ?? 0) >= 2)
    assert.equal(clients[1]?.updatesRunning(), true)
    const stop = await watching
    stop()
  } finally {
    releaseOldStart?.()
    await connections.dispose()
  }
})

test("a startUpdatesLoop that settles after dispose stops the loop on the destroyed client", async () => {
  const clients: Stub[] = []
  let releaseStart: (() => void) | undefined
  const connections = createConnections({
    sessions: async () => ({ session: "fake-session-1", registration: REGISTRATION }),
    open: () => {
      const next = stubClient({
        startUpdatesLoop: () =>
          new Promise<void>((resolve) => {
            releaseStart = resolve
          }),
      })
      clients.push(next)
      return next.client
    },
  })
  const watching = connections.watch("work", () => undefined)
  for (let turn = 0; turn < 50 && releaseStart === undefined; turn += 1) await Promise.resolve()
  assert.equal(clients[0]?.updatesStarted(), 1)
  assert.ok(releaseStart !== undefined)
  await connections.dispose()
  assert.equal(clients[0]?.destroyed(), 1)
  const release = releaseStart
  release()
  for (let turn = 0; turn < 100 && (clients[0]?.updatesStopped() ?? 0) < 2; turn += 1) await Promise.resolve()
  assert.ok((clients[0]?.updatesStopped() ?? 0) >= 2)
  await watching.catch(() => undefined)
})

test("a late auth-gone answer from an old session does not drop the replacement client", async () => {
  const stored: Record<string, StoredSession> = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  const clients: Stub[] = []
  let ended = 0
  const connections = createConnections({
    sessions: async (alias) => stored[alias],
    ended: () => {
      ended += 1
    },
    open: () => {
      const next = stubClient()
      clients.push(next)
      return next.client
    },
  })
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered: () => void = () => undefined
  const arrived = new Promise<void>((resolve) => {
    entered = resolve
  })
  try {
    const first = connections.use("work", undefined, async () => {
      entered()
      await gate
      throw rpcRefusal(401, "AUTH_KEY_UNREGISTERED")
    })
    await arrived
    assert.equal(clients.length, 1)
    stored["work"] = { session: "fake-session-2", registration: REGISTRATION }
    await connections.use("work", undefined, async () => undefined)
    assert.equal(clients.length, 2)
    assert.equal(clients[0]?.destroyed(), 1)
    release()
    await rejectsWith(() => first, needsSignIn("work"))
    assert.equal(clients[1]?.destroyed(), 0)
    assert.equal(ended, 0)
    let used: LibraryClient | undefined
    await connections.use("work", undefined, async (client) => {
      used = client
    })
    assert.equal(used, clients[1]?.client)
    assert.equal(clients.length, 2)
    assert.equal(ended, 0)
  } finally {
    release()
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

test("dropAlias and closeSession clear the failed updates loop for the alias", async () => {
  for (const mode of ["drop", "close"] as const) {
    const stored: Record<string, StoredSession> = {
      work: { session: "fake-session-1", registration: REGISTRATION },
    }
    const clients: Stub[] = []
    let failStarts = false
    const connections = createConnections({
      sessions: async (alias) => stored[alias],
      open: () => {
        if (clients.length === 2) return (clients[1] as Stub).client
        const next = stubClient({
          startUpdatesLoop: () => {
            if (failStarts) throw new Error("updates loop failed")
          },
        })
        clients.push(next)
        return next.client
      },
    })
    try {
      await connections.watch("work", () => undefined)
      failStarts = true
      stored["work"] = { session: "fake-session-2", registration: REGISTRATION }
      await connections.use("work", undefined, async () => undefined)
      for (let turn = 0; turn < 30 && clients[1]?.updatesStarted() !== 1; turn += 1) await Promise.resolve()
      for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
      assert.equal(clients[1]?.updatesStarted(), 1, mode)
      assert.equal(clients[1]?.updatesRunning(), false, mode)
      if (mode === "drop") {
        delete stored["work"]
        await rejectsWith(() => connections.use("work", undefined, async () => undefined), needsSignIn("work"))
        stored["work"] = { session: "fake-session-3", registration: REGISTRATION }
      } else {
        await connections.closeSession("fake-session-2")
        stored["work"] = { session: "fake-session-3", registration: REGISTRATION }
      }
      await connections.use("work", undefined, async () => {
        for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
      })
      for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
      assert.equal(clients[1]?.updatesStarted(), 2, mode)
    } finally {
      await connections.dispose()
    }
  }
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
