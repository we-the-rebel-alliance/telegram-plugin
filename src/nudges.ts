/**
 * The message watch behind `rpc.telegram.changed`: notes from the guarded port become coalesced, content-free nudges.
 *
 * One connection per account opens after the first successful port call for its alias; a bound operation defers it
 * until the whole operation succeeds. A note carries only where the message is, who sent it and whether it mentions
 * the signed-in user, and each affected capability emits at most once a second after a two second window. Both a note
 * and the timer firing recheck that the watch still belongs to the current stored session; a stale watch, its queued
 * timers and its state are dropped without emitting, so a later successful call can start a fresh watch. Timers call
 * `unref`, failures are ignored and disposing stops every watch and clears every timer.
 */
import type { Bus } from "@we-the-rebel-alliance/plugin-contract/bus"
import { CHATS_CAPABILITY, DIRECT_CAPABILITY, MENTIONS_CAPABILITY } from "./handlers/capabilities.ts"
import type { TelegramNote, TelegramPort, WatchStop } from "./provider/port.ts"

/** The clock and timer functions the nudges use; the globals by default. */
export interface NudgeTiming {
  readonly now?: () => number
  readonly setTimeout?: (callback: () => void, ms: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
}

/** The watch and coalescing state behind the changed nudges. */
export interface Nudges {
  /** Wrap the guarded port so a successful call starts the account's one watch. */
  observe(port: TelegramPort): TelegramPort
  /** Bind the bus the timers emit on. A note whose timer fires before this is bound is dropped. */
  bindBus(bus: Bus | undefined): void
  /** Stop every watch, clear every timer and emit nothing afterwards. */
  dispose(): void
}

interface TimerEntry {
  handle: unknown
  readonly firesAt: number
  again: boolean
  readonly generation: number
}

interface WatchState {
  readonly generation: number
  stop?: () => void
  guard?: () => Promise<boolean>
}

const FIRST_DELAY_MS = 2000
const AGAIN_DELAY_MS = 1000
const AGAIN_WINDOW_MS = 1000

function unref(handle: unknown): void {
  if (typeof handle !== "object" || handle === null) return
  const candidate = (handle as { readonly unref?: unknown }).unref
  if (typeof candidate === "function") (candidate as () => void).call(handle)
}

/** Create one message watch over a guarded port, with optional clock and timer seams. */
export function createNudges(timing: NudgeTiming = {}): Nudges {
  const now = timing.now ?? (() => Date.now())
  const setTimer = timing.setTimeout ?? ((callback: () => void, ms: number): unknown => setTimeout(callback, ms))
  const clearTimer =
    timing.clearTimeout ??
    ((handle: unknown): void => {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    })
  let bus: Bus | undefined
  let disposed = false
  let nextGeneration = 0
  const entries = new Map<string, Map<string, TimerEntry>>()
  const watches = new Map<string, WatchState>()

  const entryOf = (account: string, capability: string): TimerEntry | undefined =>
    entries.get(account)?.get(capability)

  const safeStop = (stop: unknown): void => {
    if (typeof stop !== "function") return
    try {
      ;(stop as () => void)()
    } catch {
      // Stopping a watch never throws to the caller.
    }
  }

  const clearAccountTimers = (account: string): void => {
    const byCapability = entries.get(account)
    if (byCapability === undefined) return
    for (const entry of byCapability.values()) {
      try {
        clearTimer(entry.handle)
      } catch {
        // Clearing an expired or invalid timer is ignored.
      }
    }
    entries.delete(account)
  }

  const invalidate = (account: string, generation?: number): void => {
    const state = watches.get(account)
    if (state === undefined) return
    if (generation !== undefined && state.generation !== generation) return
    watches.delete(account)
    clearAccountTimers(account)
    safeStop(state.stop)
  }

  const removeEntry = (account: string, capability: string): void => {
    const byCapability = entries.get(account)
    if (byCapability === undefined) return
    byCapability.delete(capability)
    if (byCapability.size === 0) entries.delete(account)
  }

  const setEntry = (account: string, capability: string, entry: TimerEntry): void => {
    const byCapability = entries.get(account) ?? new Map<string, TimerEntry>()
    byCapability.set(capability, entry)
    entries.set(account, byCapability)
  }

  const emit = (account: string, capability: string): void => {
    if (disposed || bus === undefined) return
    try {
      const answer = bus.emit("changed", { capability, account, reason: "message" })
      void Promise.resolve(answer).catch(() => undefined)
    } catch {
      // An emit that fails is ignored.
    }
  }

  const completeFire = (account: string, capability: string, entry: TimerEntry): void => {
    if (disposed || entryOf(account, capability) !== entry) return
    if (watches.get(account)?.generation !== entry.generation) return
    removeEntry(account, capability)
    emit(account, capability)
    if (entry.again && !disposed) {
      arm(account, capability, AGAIN_DELAY_MS, entry.generation)
    }
  }

  const fire = (account: string, capability: string, entry: TimerEntry): void => {
    if (disposed || entryOf(account, capability) !== entry) return
    const state = watches.get(account)
    if (state === undefined || state.generation !== entry.generation) return
    const guard = state.guard
    if (guard === undefined) {
      completeFire(account, capability, entry)
      return
    }
    void Promise.resolve()
      .then(() => guard())
      .then(
        (current) => {
          if (!current) {
            invalidate(account, entry.generation)
            return
          }
          completeFire(account, capability, entry)
        },
        () => invalidate(account, entry.generation),
      )
  }

  const arm = (account: string, capability: string, delay: number, generation: number): void => {
    const entry: TimerEntry = { handle: undefined, firesAt: now() + delay, again: false, generation }
    entry.handle = setTimer(() => fire(account, capability, entry), delay)
    unref(entry.handle)
    setEntry(account, capability, entry)
  }

  const note = (account: string, received: TelegramNote, generation: number): void => {
    if (disposed || watches.get(account)?.generation !== generation) return
    try {
      const capabilities = [CHATS_CAPABILITY]
      if (!received.chatId.startsWith("-")) capabilities.push(DIRECT_CAPABILITY)
      if (received.mentioned) capabilities.push(MENTIONS_CAPABILITY)
      for (const capability of capabilities) {
        const current = entryOf(account, capability)
        if (current === undefined) {
          arm(account, capability, FIRST_DELAY_MS, generation)
          continue
        }
        if (current.firesAt - now() < AGAIN_WINDOW_MS) current.again = true
      }
    } catch {
      // A listener never throws into the port.
    }
  }

  const receive = (account: string, generation: number, received: TelegramNote): void => {
    if (disposed || watches.get(account)?.generation !== generation) return
    const state = watches.get(account)
    if (state === undefined) return
    const guard = state.guard
    if (guard === undefined) {
      if (state.stop === undefined) return
      note(account, received, generation)
      return
    }
    void Promise.resolve()
      .then(() => guard())
      .then(
        (current) => {
          if (!current) {
            invalidate(account, generation)
            return
          }
          if (disposed || watches.get(account)?.generation !== generation) return
          note(account, received, generation)
        },
        () => invalidate(account, generation),
      )
  }

  const beginWatch = (account: string, port: TelegramPort): void => {
    if (disposed || watches.has(account)) return
    const generation = nextGeneration + 1
    nextGeneration = generation
    const state: WatchState = { generation }
    watches.set(account, state)
    let watch: Promise<WatchStop>
    try {
      watch = port.watch(
        account,
        (received) => receive(account, generation, received),
        undefined,
        () => invalidate(account, generation),
      )
    } catch {
      if (watches.get(account) === state) watches.delete(account)
      return
    }
    void Promise.resolve(watch).then(
      (stop) => {
        if (disposed) {
          safeStop(stop)
          return
        }
        if (watches.get(account) !== state) {
          safeStop(stop)
          return
        }
        if (typeof stop === "function") {
          state.stop = stop
          if (typeof stop.stillCurrent === "function") {
            const current = stop.stillCurrent
            state.guard = () => current.call(stop)
          }
        }
      },
      () => {
        if (watches.get(account) === state) {
          watches.delete(account)
          clearAccountTimers(account)
        }
      },
    )
  }

  const used = (account: string, port: TelegramPort): void => {
    try {
      beginWatch(account, port)
    } catch {
      // Starting the watch never fails the call that triggered it.
    }
  }

  const observe = (port: TelegramPort, track = true): TelegramPort => {
    const after = (account: string): void => {
      if (track) used(account, port)
    }
    return {
      async withSession(alias, signal, action) {
        if (!track) return port.withSession(alias, signal, (bound) => action(observe(bound, false)))
        let boundPort: TelegramPort | undefined
        const result = await port.withSession(alias, signal, (bound) => {
          boundPort = bound
          return action(observe(bound, false))
        })
        if (boundPort !== undefined) used(alias, boundPort)
        return result
      },
      async user(alias, signal) {
        const result = await port.user(alias, signal)
        after(alias)
        return result
      },
      async chats(alias, input, signal) {
        const result = await port.chats(alias, input, signal)
        after(alias)
        return result
      },
      async chat(alias, ref, signal) {
        const result = await port.chat(alias, ref, signal)
        after(alias)
        return result
      },
      async history(alias, input, signal) {
        const result = await port.history(alias, input, signal)
        after(alias)
        return result
      },
      async newer(alias, input, signal) {
        const result = await port.newer(alias, input, signal)
        after(alias)
        return result
      },
      async message(alias, input, signal) {
        const result = await port.message(alias, input, signal)
        after(alias)
        return result
      },
      async download(alias, input, signal) {
        const result = await port.download(alias, input, signal)
        after(alias)
        return result
      },
      async search(alias, input, signal) {
        const result = await port.search(alias, input, signal)
        after(alias)
        return result
      },
      async thread(alias, input, signal) {
        const result = await port.thread(alias, input, signal)
        after(alias)
        return result
      },
      async mentions(alias, input, signal) {
        const result = await port.mentions(alias, input, signal)
        after(alias)
        return result
      },
      async folders(alias, signal) {
        const result = await port.folders(alias, signal)
        after(alias)
        return result
      },
      async folderChats(alias, input, signal) {
        const result = await port.folderChats(alias, input, signal)
        after(alias)
        return result
      },
      async send(alias, input, signal) {
        const result = await port.send(alias, input, signal)
        after(alias)
        return result
      },
      async sendFiles(alias, input, signal) {
        const result = await port.sendFiles(alias, input, signal)
        after(alias)
        return result
      },
      async edit(alias, input, signal) {
        const result = await port.edit(alias, input, signal)
        after(alias)
        return result
      },
      async remove(alias, input, signal) {
        await port.remove(alias, input, signal)
        after(alias)
      },
      async markRead(alias, input, signal) {
        await port.markRead(alias, input, signal)
        after(alias)
      },
      async saveDraft(alias, input, signal) {
        await port.saveDraft(alias, input, signal)
        after(alias)
      },
      async react(alias, input, signal) {
        await port.react(alias, input, signal)
        after(alias)
      },
      async schedule(alias, input, signal) {
        const result = await port.schedule(alias, input, signal)
        after(alias)
        return result
      },
      async scheduled(alias, input, signal) {
        const result = await port.scheduled(alias, input, signal)
        after(alias)
        return result
      },
      async cancelScheduled(alias, input, signal) {
        await port.cancelScheduled(alias, input, signal)
        after(alias)
      },
      async createPoll(alias, input, signal) {
        const result = await port.createPoll(alias, input, signal)
        after(alias)
        return result
      },
      async poll(alias, input, signal) {
        const result = await port.poll(alias, input, signal)
        after(alias)
        return result
      },
      async invite(alias, input, signal) {
        await port.invite(alias, input, signal)
        after(alias)
      },
      async forward(alias, input, signal) {
        const result = await port.forward(alias, input, signal)
        after(alias)
        return result
      },
      async pin(alias, input, signal) {
        await port.pin(alias, input, signal)
        after(alias)
      },
      async unpin(alias, input, signal) {
        await port.unpin(alias, input, signal)
        after(alias)
      },
      async archive(alias, input, signal) {
        await port.archive(alias, input, signal)
        after(alias)
      },
      async closePoll(alias, input, signal) {
        const result = await port.closePoll(alias, input, signal)
        after(alias)
        return result
      },
      watch(alias, listener, signal, onInvalid) {
        return port.watch(alias, listener, signal, onInvalid)
      },
    }
  }

  return {
    observe,
    bindBus(next: Bus | undefined): void {
      bus = next
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      bus = undefined
      for (const byCapability of entries.values()) {
        for (const entry of byCapability.values()) {
          try {
            clearTimer(entry.handle)
          } catch {
            // Disposing ignores a timer failure.
          }
        }
      }
      entries.clear()
      const held = [...watches.values()]
      watches.clear()
      for (const state of held) safeStop(state.stop)
    },
  }
}
