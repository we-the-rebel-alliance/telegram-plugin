/** A manual clock and timer queue for tests that drive the message watch without waiting. */
import type { NudgeTiming } from "../../src/nudges.ts"

/** The timing seams and controls one manual clock exposes. */
export interface ManualTiming {
  readonly timing: NudgeTiming
  readonly now: () => number
  /** Advance the clock by `ms`, firing every timer due on the way in time order. */
  tick(ms: number): void
  /** How many timers are still armed. */
  pending(): number
}

/** Build a manual clock and timer queue. */
export function manualTiming(): ManualTiming {
  let current = 0
  let nextId = 1
  const queue = new Map<number, { readonly at: number; readonly callback: () => void }>()
  const timing: NudgeTiming = {
    now: () => current,
    setTimeout: (callback, ms) => {
      const id = nextId
      nextId += 1
      queue.set(id, { at: current + ms, callback })
      return id
    },
    clearTimeout: (handle) => {
      queue.delete(Number(handle))
    },
  }
  const tick = (ms: number): void => {
    const target = current + ms
    for (;;) {
      let chosenId: number | undefined
      let chosen: { readonly at: number; readonly callback: () => void } | undefined
      for (const [id, entry] of queue) {
        if (entry.at > target) continue
        if (
          chosen === undefined ||
          entry.at < chosen.at ||
          (entry.at === chosen.at && id < (chosenId ?? id))
        ) {
          chosen = entry
          chosenId = id
        }
      }
      if (chosen === undefined || chosenId === undefined) break
      queue.delete(chosenId)
      current = chosen.at
      chosen.callback()
    }
    current = target
  }
  return {
    timing,
    now: () => current,
    tick,
    pending: () => queue.size,
  }
}
