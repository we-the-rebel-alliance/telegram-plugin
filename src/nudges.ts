/**
 * The message watch behind `rpc.telegram.changed`: notes from the guarded port become coalesced, content-free nudges.
 *
 * One connection per account opens after the first successful port call for its alias. A note carries only where the
 * message is, who sent it and whether it mentions the signed-in user, and each affected capability emits at most once
 * a second after a two second window. Timers call `unref`, failures are ignored and disposing stops every watch and
 * clears every timer.
 */
import type { Bus } from "@we-the-rebel-alliance/plugin-contract/bus"
import { CHATS_CAPABILITY, DIRECT_CAPABILITY, MENTIONS_CAPABILITY } from "./handlers/capabilities.ts"
import type { TelegramNote, TelegramPort } from "./provider/port.ts"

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
  const entries = new Map<string, Map<string, TimerEntry>>()
  const pending = new Set<string>()
  const started = new Set<string>()
  const stops = new Map<string, () => void>()

  const entryOf = (account: string, capability: string): TimerEntry | undefined =>
    entries.get(account)?.get(capability)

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

  const fire = (account: string, capability: string, entry: TimerEntry): void => {
    if (disposed || entryOf(account, capability) !== entry) return
    removeEntry(account, capability)
    emit(account, capability)
    if (entry.again && !disposed) {
      arm(account, capability, AGAIN_DELAY_MS)
    }
  }

  const arm = (account: string, capability: string, delay: number): void => {
    const entry: TimerEntry = { handle: undefined, firesAt: now() + delay, again: false }
    entry.handle = setTimer(() => fire(account, capability, entry), delay)
    unref(entry.handle)
    setEntry(account, capability, entry)
  }

  const note = (account: string, received: TelegramNote): void => {
    if (disposed) return
    try {
      const capabilities = [CHATS_CAPABILITY]
      if (!received.chatId.startsWith("-")) capabilities.push(DIRECT_CAPABILITY)
      if (received.mentioned) capabilities.push(MENTIONS_CAPABILITY)
      for (const capability of capabilities) {
        const current = entryOf(account, capability)
        if (current === undefined) {
          arm(account, capability, FIRST_DELAY_MS)
          continue
        }
        if (current.firesAt - now() < AGAIN_WINDOW_MS) current.again = true
      }
    } catch {
      // A listener never throws into the port.
    }
  }

  const beginWatch = (account: string, port: TelegramPort): void => {
    if (disposed || started.has(account) || pending.has(account)) return
    pending.add(account)
    let watch: Promise<() => void>
    try {
      watch = port.watch(account, (received) => note(account, received))
    } catch {
      pending.delete(account)
      return
    }
    void Promise.resolve(watch).then(
      (stop) => {
        pending.delete(account)
        if (disposed) {
          if (typeof stop === "function") {
            try {
              stop()
            } catch {
              // Disposing ignores a stop failure.
            }
          }
          return
        }
        started.add(account)
        if (typeof stop === "function") stops.set(account, stop)
      },
      () => {
        pending.delete(account)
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

  const observe = (port: TelegramPort): TelegramPort => ({
    async withSession(alias, signal, action) {
      return port.withSession(alias, signal, (bound) => action(observe(bound)))
    },
    async user(alias, signal) {
          const result = await port.user(alias, signal)
          used(alias, port)
          return result
        },
        async chats(alias, input, signal) {
          const result = await port.chats(alias, input, signal)
          used(alias, port)
          return result
        },
        async chat(alias, ref, signal) {
          const result = await port.chat(alias, ref, signal)
          used(alias, port)
          return result
        },
        async history(alias, input, signal) {
          const result = await port.history(alias, input, signal)
          used(alias, port)
          return result
        },
        async newer(alias, input, signal) {
          const result = await port.newer(alias, input, signal)
          used(alias, port)
          return result
        },
        async message(alias, input, signal) {
          const result = await port.message(alias, input, signal)
          used(alias, port)
          return result
        },
        async download(alias, input, signal) {
          const result = await port.download(alias, input, signal)
          used(alias, port)
          return result
        },
        async search(alias, input, signal) {
          const result = await port.search(alias, input, signal)
          used(alias, port)
          return result
        },
        async thread(alias, input, signal) {
          const result = await port.thread(alias, input, signal)
          used(alias, port)
          return result
        },
        async mentions(alias, input, signal) {
          const result = await port.mentions(alias, input, signal)
          used(alias, port)
          return result
        },
        async folders(alias, signal) {
          const result = await port.folders(alias, signal)
          used(alias, port)
          return result
        },
        async folderChats(alias, input, signal) {
          const result = await port.folderChats(alias, input, signal)
          used(alias, port)
          return result
        },
        async send(alias, input, signal) {
          const result = await port.send(alias, input, signal)
          used(alias, port)
          return result
        },
        async sendFiles(alias, input, signal) {
          const result = await port.sendFiles(alias, input, signal)
          used(alias, port)
          return result
        },
        async edit(alias, input, signal) {
          const result = await port.edit(alias, input, signal)
          used(alias, port)
          return result
        },
        async remove(alias, input, signal) {
          await port.remove(alias, input, signal)
          used(alias, port)
        },
        async markRead(alias, input, signal) {
          await port.markRead(alias, input, signal)
          used(alias, port)
        },
        async saveDraft(alias, input, signal) {
          await port.saveDraft(alias, input, signal)
          used(alias, port)
        },
        async react(alias, input, signal) {
          await port.react(alias, input, signal)
          used(alias, port)
        },
        async schedule(alias, input, signal) {
          const result = await port.schedule(alias, input, signal)
          used(alias, port)
          return result
        },
        async scheduled(alias, input, signal) {
          const result = await port.scheduled(alias, input, signal)
          used(alias, port)
          return result
        },
        async cancelScheduled(alias, input, signal) {
          await port.cancelScheduled(alias, input, signal)
          used(alias, port)
        },
        async createPoll(alias, input, signal) {
          const result = await port.createPoll(alias, input, signal)
          used(alias, port)
          return result
        },
        async poll(alias, input, signal) {
          const result = await port.poll(alias, input, signal)
          used(alias, port)
          return result
        },
        async invite(alias, input, signal) {
          await port.invite(alias, input, signal)
          used(alias, port)
        },
        async forward(alias, input, signal) {
          const result = await port.forward(alias, input, signal)
          used(alias, port)
          return result
        },
        async pin(alias, input, signal) {
          await port.pin(alias, input, signal)
          used(alias, port)
        },
        async unpin(alias, input, signal) {
          await port.unpin(alias, input, signal)
          used(alias, port)
        },
        async archive(alias, input, signal) {
          await port.archive(alias, input, signal)
          used(alias, port)
        },
        async closePoll(alias, input, signal) {
          const result = await port.closePoll(alias, input, signal)
          used(alias, port)
          return result
        },
    watch(alias, listener, signal) {
      return port.watch(alias, listener, signal)
    },
  })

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
      pending.clear()
      const held = [...stops.values()]
      stops.clear()
      started.clear()
      for (const stop of held) {
        try {
          stop()
        } catch {
          // Disposing ignores a stop failure.
        }
      }
    },
  }
}
