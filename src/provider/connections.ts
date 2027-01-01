/**
 * One Telegram client per account alias, opened on first use and shared while the stored session stays the same.
 *
 * Every call reads the host's stored session again. A changed or removed session closes the stale client; concurrent
 * opens for the same session share one promise. A bound operation pins its exact stored session and refuses a changed
 * session before each dispatch. An auth-gone answer closes the client, reports the account ended once through `ended`
 * and refuses with NEEDS_SIGN_IN; a local missing or unreadable stored session is not provider revocation. Each watch,
 * listener and updates loop is pinned to the exact session entry that established it and fails closed on a session
 * change, failed validation or unreadable session, with no replacement watch started.
 */
import type { Message } from "@mtcute/core"
import { failure, RefusalError } from "../errors.ts"
import type { SharedRegistrationSource } from "../registration.ts"
import { failureOf, isSessionGone } from "./failures.ts"
import { openClient, type ClientOpener, type LibraryClient } from "./client.ts"
import type { WatchStop } from "./port.ts"
import type { StoredSession, TelegramRegistration } from "./sign-in.ts"
import { needsSignIn, noRegistration, registrationUnavailable, shuttingDown } from "./telegram.ts"

/** The options that build the per-alias connection manager. */
interface ConnectionsOptions {
  readonly sessions: (alias: string) => Promise<StoredSession | undefined>
  readonly shared?: SharedRegistrationSource
  readonly ended?: (alias: string) => void | Promise<void>
  readonly open?: ClientOpener
}

/** The per-alias connection manager the adapter and sign-in share. */
export interface Connections {
  use<T>(
    alias: string,
    signal: AbortSignal | undefined,
    action: (client: LibraryClient, checkpoint?: () => Promise<void>) => Promise<T>,
  ): Promise<T>
  /** Bind one operation to the alias's exact current session and refuse a changed stored session before dispatch. */
  bind<T>(
    alias: string,
    signal: AbortSignal | undefined,
    action: (bound: Connections) => Promise<T>,
  ): Promise<T>
  watch(
    alias: string,
    listener: (message: Message) => void,
    signal?: AbortSignal,
    onInvalid?: () => void,
  ): Promise<WatchStop>
  closeSession(session: string): Promise<void>
  dispose(): Promise<void>
}

interface Entry {
  readonly alias: string
  readonly key: string
  readonly session: string
  readonly registration: TelegramRegistration
  readonly client: LibraryClient
}

interface Opening {
  readonly key: string
  readonly session: string
  readonly promise: Promise<Entry>
}

interface Watcher {
  readonly wrapper: (message: Message) => void
  readonly entry: Entry
  readonly onInvalid: (() => void) | undefined
  attached: LibraryClient | undefined
  active: boolean
}

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function keyOf(session: string, registration: TelegramRegistration | undefined): string {
  return registration === undefined ? `${session}\nshared` : `${session}\n${registration.id}\n${registration.hash}`
}

async function destroyClient(client: LibraryClient): Promise<void> {
  try {
    await client.destroy()
  } catch {
    // Closing a client never throws to its caller.
  }
}

/** Build the per-alias connection manager. */
export function createConnections(options: ConnectionsOptions): Connections {
  const open = options.open ?? openClient
  const entries = new Map<string, Entry>()
  const openings = new Map<string, Opening>()
  const watchers = new Map<string, Set<Watcher>>()
  const loops = new Map<string, LibraryClient>()
  const loopFailed = new Map<string, LibraryClient>()
  const endedKeys = new Map<string, string>()
  let disposed = false
  let disposal: Promise<void> | undefined

  const stopClientLoop = async (client: LibraryClient): Promise<void> => {
    try {
      await client.stopUpdatesLoop()
    } catch {
      // Stopping updates on a client that is closing never throws to the caller.
    }
  }

  const stopLoop = async (alias: string, client: LibraryClient): Promise<void> => {
    if (loops.get(alias) !== client) return
    loops.delete(alias)
    await stopClientLoop(client)
  }

  const startLoop = async (alias: string, client: LibraryClient): Promise<void> => {
    if (loops.get(alias) === client) return
    const previous = loops.get(alias)
    if (previous !== undefined) await stopLoop(alias, previous)
    loops.set(alias, client)
    try {
      await client.startUpdatesLoop()
    } catch (error) {
      if (loops.get(alias) === client) loops.delete(alias)
      if (!disposed && entries.get(alias)?.client === client) loopFailed.set(alias, client)
      throw error
    }
    if (loopFailed.get(alias) === client) loopFailed.delete(alias)
    if (disposed || entries.get(alias)?.client !== client || loops.get(alias) !== client) {
      if (loops.get(alias) === client) loops.delete(alias)
      await stopClientLoop(client)
    }
  }

  const dropEntryWatchers = (alias: string, entry: Entry): void => {
    const held = watchers.get(alias)
    if (held === undefined) return
    for (const watcher of [...held]) {
      if (watcher.entry !== entry) continue
      watcher.active = false
      if (watcher.attached !== undefined) {
        watcher.attached.onNewMessage.remove(watcher.wrapper)
        watcher.attached = undefined
      }
      held.delete(watcher)
      if (watcher.onInvalid !== undefined) {
        try {
          watcher.onInvalid()
        } catch {
          // Invalidating a watcher never breaks the connection manager.
        }
      }
    }
    if (held.size === 0) watchers.delete(alias)
  }

  const dropAlias = async (alias: string): Promise<void> => {
    loopFailed.delete(alias)
    const entry = entries.get(alias)
    if (entry === undefined) return
    entries.delete(alias)
    dropEntryWatchers(alias, entry)
    await stopLoop(alias, entry.client)
    await destroyClient(entry.client)
  }

  const endSession = async (alias: string, client: LibraryClient, key: string): Promise<void> => {
    const current = entries.get(alias)
    if (current === undefined || current.client !== client) return
    const once = endedKeys.get(alias) !== key
    if (once) endedKeys.set(alias, key)
    await dropAlias(alias)
    if (once) {
      try {
        await options.ended?.(alias)
      } catch {
        // Reporting the end to the host never changes the refusal.
      }
    }
  }

  const ensureEntry = (
    alias: string,
    session: string,
    registration: TelegramRegistration | undefined,
    key: string,
  ): Promise<Entry> => {
    const existing = entries.get(alias)
    if (existing !== undefined && existing.key === key) return Promise.resolve(existing)
    const currentOpening = openings.get(alias)
    if (currentOpening !== undefined && currentOpening.key === key) return currentOpening.promise
    let resolveEntry: (entry: Entry) => void = () => undefined
    let rejectEntry: (error: unknown) => void = () => undefined
    const promise = new Promise<Entry>((resolve, reject) => {
      resolveEntry = resolve
      rejectEntry = reject
    })
    const record: Opening = { key, session, promise }
    openings.set(alias, record)
    void (async () => {
      if (existing !== undefined) await dropAlias(alias)
      if (disposed) {
        if (openings.get(alias) === record) openings.delete(alias)
        rejectEntry(shuttingDown())
        return
      }
      if (openings.get(alias) !== record) {
        rejectEntry(failure("UNAVAILABLE", "the account's session changed while it was opening", "Try again."))
        return
      }
      if (registration === undefined) {
        if (openings.get(alias) === record) openings.delete(alias)
        rejectEntry(noRegistration(alias))
        return
      }
      let client: LibraryClient
      try {
        client = await open(registration, session, alias)
      } catch (error) {
        if (openings.get(alias) === record) openings.delete(alias)
        rejectEntry(error)
        return
      }
      if (disposed) {
        if (openings.get(alias) === record) openings.delete(alias)
        await destroyClient(client)
        rejectEntry(shuttingDown())
        return
      }
      if (openings.get(alias) !== record) {
        await destroyClient(client)
        rejectEntry(failure("UNAVAILABLE", "the account's session changed while it was opening", "Try again."))
        return
      }
      openings.delete(alias)
      const current = entries.get(alias)
      if (current !== undefined) await dropAlias(alias)
      const entry: Entry = { alias, key, session, registration, client }
      entries.set(alias, entry)
      resolveEntry(entry)
    })()
    return promise
  }

  const sessionChanged = (): Error =>
    failure("ACCOUNT_MISMATCH", "the account's session changed during the read", "Read again from a fresh call.")

  const assertBoundEntry = async (alias: string, entry: Entry, key: string): Promise<void> => {
    if (disposed) throw shuttingDown()
    let stored: StoredSession | undefined
    try {
      stored = await options.sessions(alias)
    } catch (error) {
      if (entries.get(alias) === entry) await dropAlias(alias)
      throw error
    }
    if (disposed) {
      if (entries.get(alias) === entry) await dropAlias(alias)
      throw shuttingDown()
    }
    if (stored === undefined) {
      if (entries.get(alias) === entry) await dropAlias(alias)
      throw needsSignIn(alias)
    }
    if (keyOf(stored.session, stored.registration) !== key || entries.get(alias) !== entry) {
      if (entries.get(alias) === entry) await dropAlias(alias)
      throw sessionChanged()
    }
  }

  const acquire = async (
    alias: string,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly entry: Entry; readonly key: string; readonly failedBefore: LibraryClient | undefined }> => {
    if (disposed) throw shuttingDown()
    if (aborted(signal)) throw failureOf(undefined, { ...(signal === undefined ? {} : { signal }) })
    let stored: StoredSession | undefined
    try {
      stored = await options.sessions(alias)
    } catch (error) {
      if (entries.has(alias)) await dropAlias(alias)
      throw error
    }
    if (disposed) throw shuttingDown()
    if (aborted(signal)) throw failureOf(undefined, { ...(signal === undefined ? {} : { signal }) })
    if (stored === undefined) {
      if (entries.has(alias)) await dropAlias(alias)
      endedKeys.delete(alias)
      throw needsSignIn(alias)
    }
    const own = stored.registration
    const key = keyOf(stored.session, own)
    const ended = endedKeys.get(alias)
    if (ended === key) {
      await dropAlias(alias)
      throw needsSignIn(alias)
    }
    if (ended !== undefined) endedKeys.delete(alias)
    let registration: TelegramRegistration | undefined = own
    if (own === undefined) {
      const existing = entries.get(alias)
      const opening = openings.get(alias)
      const held =
        (existing !== undefined && existing.key === key) || (opening !== undefined && opening.key === key)
      if (!held) {
        const source = options.shared
        if (source === undefined) {
          if (entries.has(alias)) await dropAlias(alias)
          throw noRegistration(alias)
        }
        const answer = await source.resolve(signal)
        if (disposed) throw shuttingDown()
        if (aborted(signal)) throw failureOf(undefined, { ...(signal === undefined ? {} : { signal }) })
        if (answer.registration !== undefined) {
          registration = answer.registration
        } else if (answer.reason === "unavailable" || answer.reason === "malformed") {
          if (entries.has(alias)) await dropAlias(alias)
          const opening = openings.get(alias)
          if (opening !== undefined && opening.key !== key) openings.delete(alias)
          throw registrationUnavailable(alias)
        } else {
          if (entries.has(alias)) await dropAlias(alias)
          throw noRegistration(alias)
        }
      }
    }
    const failedBefore = loopFailed.get(alias)
    const entry = await ensureEntry(alias, stored.session, registration, key)
    if (disposed) throw shuttingDown()
    if (aborted(signal)) throw failureOf(undefined, { ...(signal === undefined ? {} : { signal }) })
    return { entry, key, failedBefore }
  }

  const retryFailedLoop = (alias: string, entry: Entry, failedBefore: LibraryClient | undefined): void => {
    const held = watchers.get(alias)
    if (
      failedBefore === entry.client &&
      !disposed &&
      entries.get(alias) === entry &&
      held !== undefined &&
      held.size > 0 &&
      loops.get(alias) !== entry.client &&
      loopFailed.get(alias) === entry.client
    ) {
      loopFailed.delete(alias)
      void startLoop(alias, entry.client).catch(() => undefined)
    }
  }

  const use: Connections["use"] = async (alias, signal, action) => {
    let heldClient: LibraryClient | undefined
    let heldKey: string | undefined
    try {
      const { entry, key, failedBefore } = await acquire(alias, signal)
      heldClient = entry.client
      heldKey = key
      const checkpoint = (): Promise<void> => assertBoundEntry(alias, entry, key)
      const value = await action(entry.client, checkpoint)
      await checkpoint()
      retryFailedLoop(alias, entry, failedBefore)
      return value
    } catch (error) {
      if (error instanceof RefusalError) throw error
      if (isSessionGone(error)) {
        if (heldClient !== undefined && heldKey !== undefined) await endSession(alias, heldClient, heldKey)
        throw needsSignIn(alias)
      }
      throw error
    }
  }

  const bind: Connections["bind"] = async (alias, signal, action) => {
    let heldClient: LibraryClient | undefined
    let heldKey: string | undefined
    try {
      const { entry, key, failedBefore } = await acquire(alias, signal)
      heldClient = entry.client
      heldKey = key
      const assertStillBound = (): Promise<void> => assertBoundEntry(alias, entry, key)
      const assertBound = async (callSignal: AbortSignal | undefined): Promise<void> => {
        if (disposed) throw shuttingDown()
        if (aborted(callSignal)) throw failureOf(undefined, { ...(callSignal === undefined ? {} : { signal: callSignal }) })
        await assertStillBound()
        if (aborted(callSignal)) throw failureOf(undefined, { ...(callSignal === undefined ? {} : { signal: callSignal }) })
      }
      const bound: Connections = {
        async use<T>(
          callAlias: string,
          callSignal: AbortSignal | undefined,
          runAction: (client: LibraryClient, checkpoint?: () => Promise<void>) => Promise<T>,
        ): Promise<T> {
          if (callAlias !== alias) throw sessionChanged()
          await assertBound(callSignal)
          const result = await runAction(entry.client, assertStillBound)
          await assertStillBound()
          return result
        },
        async bind<T>(
          callAlias: string,
          callSignal: AbortSignal | undefined,
          runAction: (next: Connections) => Promise<T>,
        ): Promise<T> {
          if (callAlias !== alias) throw sessionChanged()
          await assertBound(callSignal)
          const result = await runAction(bound)
          await assertStillBound()
          return result
        },
        async watch(callAlias, listener, callSignal, onInvalid) {
          if (callAlias !== alias) throw sessionChanged()
          await assertBound(callSignal)
          let stop: WatchStop | undefined
          try {
            stop = await attachWatch(alias, callSignal, entry, listener, onInvalid)
            await assertStillBound()
            return stop
          } catch (error) {
            stop?.()
            if (error instanceof RefusalError) throw error
            if (isSessionGone(error)) {
              if (heldClient !== undefined && heldKey !== undefined) await endSession(alias, heldClient, heldKey)
              throw needsSignIn(alias)
            }
            throw error
          }
        },
        closeSession(session) {
          return closeSession(session)
        },
        dispose() {
          return dispose()
        },
      }
      const value = await action(bound)
      await assertStillBound()
      retryFailedLoop(alias, entry, failedBefore)
      return value
    } catch (error) {
      if (error instanceof RefusalError) throw error
      if (isSessionGone(error)) {
        if (heldClient !== undefined && heldKey !== undefined) await endSession(alias, heldClient, heldKey)
        throw needsSignIn(alias)
      }
      throw error
    }
  }

  const attachWatch = async (
    alias: string,
    signal: AbortSignal | undefined,
    entry: Entry,
    listener: (message: Message) => void,
    onInvalid?: () => void,
  ): Promise<WatchStop> => {
    if (aborted(signal)) throw failureOf(undefined, { ...(signal === undefined ? {} : { signal }) })
    const client = entry.client
    const wrappers = watchers.get(alias) ?? new Set<Watcher>()
    let watcher: Watcher | undefined
    let stopped = false
    const wrapper = (message: Message): void => {
      if (disposed || stopped || watcher === undefined || !watcher.active) return
      const held = watchers.get(alias)
      if (
        entries.get(alias) !== entry ||
        held === undefined ||
        !held.has(watcher)
      ) {
        watcher.active = false
        if (watcher.attached !== undefined) {
          watcher.attached.onNewMessage.remove(wrapper)
          watcher.attached = undefined
        }
        return
      }
      try {
        listener(message)
      } catch {
        // A watch listener never breaks the port.
      }
    }
    watcher = { wrapper, entry, onInvalid, attached: client, active: true }
    wrappers.add(watcher)
    watchers.set(alias, wrappers)
    client.onNewMessage.add(wrapper)
    try {
      await startLoop(alias, client)
    } catch (error) {
      watcher.active = false
      wrappers.delete(watcher)
      if (wrappers.size === 0 && watchers.get(alias) === wrappers) watchers.delete(alias)
      client.onNewMessage.remove(wrapper)
      watcher.attached = undefined
      throw error
    }
    const stillCurrent = async (): Promise<boolean> => {
      if (disposed || stopped || watcher === undefined || !watcher.active) return false
      const held = watchers.get(alias)
      if (entries.get(alias) !== entry || held === undefined || !held.has(watcher)) return false
      let stored: StoredSession | undefined
      try {
        stored = await options.sessions(alias)
      } catch {
        if (entries.get(alias) === entry) await dropAlias(alias)
        return false
      }
      if (disposed || stopped || watcher === undefined || !watcher.active) return false
      const heldAfter = watchers.get(alias)
      if (entries.get(alias) !== entry || heldAfter === undefined || !heldAfter.has(watcher)) return false
      if (stored !== undefined && keyOf(stored.session, stored.registration) === entry.key) return true
      if (entries.get(alias) === entry) await dropAlias(alias)
      return false
    }
    const stop = Object.assign(
      (): void => {
        if (stopped) return
        stopped = true
        if (watcher !== undefined) watcher.active = false
        const held = watchers.get(alias)
        if (held !== undefined && watcher !== undefined) {
          held.delete(watcher)
          const attached = watcher.attached
          if (attached !== undefined) attached.onNewMessage.remove(wrapper)
          watcher.attached = undefined
          if (held.size === 0) {
            watchers.delete(alias)
            if (attached !== undefined) void stopLoop(alias, attached)
          }
        }
        signal?.removeEventListener("abort", stop)
      },
      { stillCurrent },
    )
    if (signal !== undefined) signal.addEventListener("abort", stop, { once: true })
    return stop
  }

  const watch: Connections["watch"] = async (alias, listener, signal, onInvalid) => {
    if (disposed) throw shuttingDown()
    if (aborted(signal)) throw failureOf(undefined, { ...(signal === undefined ? {} : { signal }) })
    let heldClient: LibraryClient | undefined
    let heldKey: string | undefined
    try {
      const { entry, key, failedBefore } = await acquire(alias, signal)
      heldClient = entry.client
      heldKey = key
      const checkpoint = (): Promise<void> => assertBoundEntry(alias, entry, key)
      await checkpoint()
      const stop = await attachWatch(alias, signal, entry, listener, onInvalid)
      try {
        await checkpoint()
      } catch (error) {
        stop()
        throw error
      }
      retryFailedLoop(alias, entry, failedBefore)
      return stop
    } catch (error) {
      if (error instanceof RefusalError) throw error
      if (isSessionGone(error)) {
        if (heldClient !== undefined && heldKey !== undefined) await endSession(alias, heldClient, heldKey)
        throw needsSignIn(alias)
      }
      throw error
    }
  }

  const closeSession: Connections["closeSession"] = async (session) => {
    const held = [...entries.values()].filter((entry) => entry.session === session)
    for (const entry of held) {
      loopFailed.delete(entry.alias)
      entries.delete(entry.alias)
      dropEntryWatchers(entry.alias, entry)
      await stopLoop(entry.alias, entry.client)
      await destroyClient(entry.client)
    }
    for (const opening of [...openings.values()].filter((entry) => entry.session === session)) {
      try {
        const entry = await opening.promise
        if (entry.session === session && entries.get(entry.alias) === entry) {
          loopFailed.delete(entry.alias)
          entries.delete(entry.alias)
          dropEntryWatchers(entry.alias, entry)
          await stopLoop(entry.alias, entry.client)
          await destroyClient(entry.client)
        }
      } catch {
        // An opening that failed has no client to close.
      }
    }
  }

  const dispose: Connections["dispose"] = () => {
    if (disposal !== undefined) return disposal
    disposed = true
    disposal = (async () => {
      const openEntries = [...entries.values()]
      entries.clear()
      loopFailed.clear()
      for (const entry of openEntries) {
        dropEntryWatchers(entry.alias, entry)
        await stopLoop(entry.alias, entry.client)
        await destroyClient(entry.client)
      }
      for (const [alias, client] of [...loops]) await stopLoop(alias, client)
      openings.clear()
      for (const [alias, held] of watchers) {
        for (const watcher of held) {
          watcher.active = false
          if (watcher.attached !== undefined) watcher.attached.onNewMessage.remove(watcher.wrapper)
          watcher.attached = undefined
        }
        watchers.delete(alias)
      }
    })()
    return disposal
  }

  return { use, bind, watch, closeSession, dispose }
}
