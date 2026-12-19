/**
 * The deployment's shared Telegram registration: the environment first, else the host's connector broker.
 *
 * The environment route reads `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` once at creation. The broker route asks the
 * connector token helper lazily, holds the pair in memory only for at most its stated life and never more than ten
 * minutes, and remembers a failure briefly. A problem sentence names no value and logs nothing.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { connectorToken, type ConnectorTokenResult } from "@we-the-rebel-alliance/plugin-contract/credentials"
import type { TelegramRegistration } from "./provider/sign-in.ts"

const sessionStorage = new AsyncLocalStorage<string | undefined>()

/** Run `fn` with `sessionID` bound for downstream `SharedRegistrationSource.resolve()` calls. */
export function runWithSessionID<T>(sessionID: string | undefined, fn: () => T): T {
  const clean = typeof sessionID === "string" && sessionID !== "" ? sessionID : undefined
  return sessionStorage.run(clean, fn)
}

/** Active OpenCode session id for the current handler invocation, when inside `runWithSessionID`. */
export function currentSessionID(): string | undefined {
  return sessionStorage.getStore()
}

const INCOMPLETE =
  "the shared Telegram registration in the environment is incomplete: set both TELEGRAM_API_ID and TELEGRAM_API_HASH, or neither"
const INVALID =
  "the shared Telegram registration in the environment is not valid: TELEGRAM_API_ID must be a number and TELEGRAM_API_HASH 32 hexadecimal characters"
const BROKER_MALFORMED =
  "the shared Telegram registration from the host's connector broker is not valid, so no shared Telegram registration is used"

/** The longest wait for a broker answer, in milliseconds. */
export const BROKER_WAIT_MS = 5000
/** The longest life a held broker registration has, in milliseconds. */
export const BROKER_MAX_LIFE_MS = 600_000
/** How long a broker failure is remembered before the broker is asked again, in milliseconds. */
export const BROKER_RETRY_MS = 10_000
/** The delays for background retries after a failed ask, in milliseconds, one retry per entry. */
export const BROKER_BACKGROUND_RETRY_MS = [10_000, 30_000, 60_000, 120_000, 300_000] as const

/** Read the shared Telegram registration from the environment, or answer the one problem with it. */
export function sharedRegistration(
  env: Readonly<Record<string, string | undefined>>,
): { readonly registration?: TelegramRegistration; readonly problem?: string } {
  const idText = (env["TELEGRAM_API_ID"] ?? "").trim()
  const hashText = (env["TELEGRAM_API_HASH"] ?? "").trim()
  if (idText === "" && hashText === "") return {}
  if (idText === "" || hashText === "") return { problem: INCOMPLETE }
  if (!/^[0-9]{1,12}$/.test(idText) || Number(idText) <= 0 || !/^[0-9a-fA-F]{32}$/.test(hashText)) {
    return { problem: INVALID }
  }
  return { registration: { id: Number(idText), hash: hashText.toLowerCase() } }
}

/** Parse a broker access token as the exact compact pair, or answer undefined without repairing anything. */
export function parseBrokerRegistration(token: string): TelegramRegistration | undefined {
  let value: unknown
  try {
    value = JSON.parse(token)
  } catch {
    return undefined
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (Object.keys(record).length !== 2 || !Object.hasOwn(record, "id") || !Object.hasOwn(record, "hash")) {
    return undefined
  }
  const id = record["id"]
  const hash = record["hash"]
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) return undefined
  if (typeof hash !== "string" || !/^[0-9a-f]{32}$/.test(hash)) return undefined
  if (token !== JSON.stringify({ id, hash }) && token !== JSON.stringify({ hash, id })) return undefined
  return { id, hash }
}

/** Build the broker ask for the telegram connector with the registration read scope. Never passes integration. */
export function brokerAsk(
  options: Readonly<Record<string, unknown>>,
  env: Readonly<Record<string, string | undefined>>,
): (signal: AbortSignal, sessionID?: string) => Promise<ConnectorTokenResult> {
  return (signal, sessionID) => {
    const clean = typeof sessionID === "string" && sessionID !== "" ? sessionID : currentSessionID()
    return connectorToken("telegram", {
      plugin: "telegram",
      options,
      env,
      ...(clean === undefined ? {} : { sessionID: clean }),
      scope: "registration:read",
      timeoutMs: BROKER_WAIT_MS,
      signal,
    })
  }
}

/** What one shared registration resolve answers. */
export type SharedRegistrationAnswer =
  | { readonly registration: TelegramRegistration; readonly route: "environment" | "broker" }
  | { readonly registration?: undefined; readonly reason: "absent" | "unavailable" | "malformed" }

/** The shared registration resolver the accounts, the sign-in and the connections ask. */
export interface SharedRegistrationSource {
  /** The shared registration now: the environment's, else the broker's, asked again when the held one has run out. Never throws. */
  resolve(signal?: AbortSignal, sessionID?: string): Promise<SharedRegistrationAnswer>
  /** Whether a shared registration was available at the last answer. Synchronous, no I/O, and it starts a background resolve when nothing fresh is known. */
  expected(): boolean
  /** The problem sentences for `status`, value free: the environment's problem, or the malformed broker answer. */
  problems(): readonly string[]
  /** Drop the held value and stop timers. */
  dispose(): void
}

/** The reload gate for changes that arrive before setup has finished. */
export interface ReloadGate {
  changed(): void
  ready(): void
  close(): void
}

/** Build a gate that holds changes until ready, flushes once, and calls reload without waiting or throwing. */
export function createReloadGate(reload: () => void | Promise<void>): ReloadGate {
  let isReady = false
  let pending = false
  let closed = false
  const run = (): void => {
    try {
      void Promise.resolve(reload()).catch(() => undefined)
    } catch {
      // Errors from reload are swallowed.
    }
  }
  return {
    changed() {
      if (closed) return
      if (!isReady) {
        pending = true
        return
      }
      run()
    },
    ready() {
      if (closed || isReady) return
      isReady = true
      if (pending) {
        pending = false
        run()
      }
    },
    close() {
      closed = true
      pending = false
    },
  }
}

/** The options that build the shared registration resolver. */
export interface SharedRegistrationOptions {
  readonly env: Readonly<Record<string, string | undefined>>
  /** Asks the broker. Absent means no broker route at all. */
  readonly ask?: (signal: AbortSignal, sessionID?: string) => Promise<ConnectorTokenResult>
  /** Called, with no argument, when `expected()` changes after a resolve. Errors from it are swallowed. */
  readonly changed?: () => void | Promise<void>
  readonly now?: () => number
  readonly later?: (fn: () => void, ms: number) => () => void
}

type BrokerReason = "absent" | "unavailable" | "malformed"

type AskOutcome =
  | { readonly kind: "registration"; readonly registration: TelegramRegistration; readonly expiresIn: unknown }
  | { readonly kind: BrokerReason }

interface Held {
  readonly registration: TelegramRegistration
  readonly expiresAt: number
  cancel: (() => void) | undefined
}

interface Waiter {
  settle(answer: SharedRegistrationAnswer): void
}

interface InFlight {
  readonly controller: AbortController
  readonly waiters: Set<Waiter>
  cancelTimer: (() => void) | undefined
  done: boolean
  answer: SharedRegistrationAnswer | undefined
}

function defaultLater(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => {
    clearTimeout(timer)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function interpret(raw: unknown): AskOutcome {
  if (!isRecord(raw)) return { kind: "unavailable" }
  if (raw["ok"] === true) {
    const value = raw["value"]
    if (!isRecord(value)) return { kind: "unavailable" }
    if (value["source"] !== "host") return { kind: "absent" }
    const accessToken = value["accessToken"]
    if (typeof accessToken !== "string") return { kind: "malformed" }
    const registration = parseBrokerRegistration(accessToken)
    if (registration === undefined) return { kind: "malformed" }
    return { kind: "registration", registration, expiresIn: value["expiresIn"] }
  }
  if (raw["ok"] === false) {
    const code = raw["code"]
    if (typeof code !== "string" || code === "") return { kind: "unavailable" }
    if (code === "UNAVAILABLE") return { kind: "unavailable" }
    return { kind: "absent" }
  }
  return { kind: "unavailable" }
}

/** Build the shared registration resolver: environment first, else the broker asked lazily and held in memory only. */
export function createSharedRegistration(options: SharedRegistrationOptions): SharedRegistrationSource {
  const envResult = sharedRegistration(options.env)
  const now = options.now ?? Date.now
  const later = options.later ?? defaultLater
  const ask = options.ask
  let lastExpected = envResult.registration !== undefined
  let lastBrokerReason: BrokerReason | undefined
  const heldBySession = new Map<string, Held>()
  const failureBySession = new Map<string, { readonly reason: BrokerReason; readonly until: number }>()
  const inflightBySession = new Map<string, InFlight>()
  let disposed = false
  let retryCancel: (() => void) | undefined
  let retryIndex = 0
  let scheduleRetry: () => void = () => undefined

  const notifyChanged = (): void => {
    if (options.changed === undefined) return
    try {
      void Promise.resolve(options.changed()).catch(() => undefined)
    } catch {
      // Errors from changed are swallowed.
    }
  }

  const setExpected = (value: boolean): void => {
    if (lastExpected === value) return
    lastExpected = value
    notifyChanged()
  }

  const cancelRetry = (): void => {
    if (retryCancel === undefined) return
    const cancel = retryCancel
    retryCancel = undefined
    cancel()
  }

  const dropHeld = (key?: string): void => {
    if (key !== undefined) {
      const entry = heldBySession.get(key)
      if (entry === undefined) return
      heldBySession.delete(key)
      const cancel = entry.cancel
      entry.cancel = undefined
      if (cancel !== undefined) cancel()
      return
    }
    for (const entry of heldBySession.values()) {
      const cancel = entry.cancel
      entry.cancel = undefined
      if (cancel !== undefined) cancel()
    }
    heldBySession.clear()
  }

  const freshHeld = (key: string): TelegramRegistration | undefined => {
    const entry = heldBySession.get(key)
    if (entry === undefined) return undefined
    if (now() >= entry.expiresAt) {
      dropHeld(key)
      return undefined
    }
    return entry.registration
  }

  const freshFailure = (key: string): BrokerReason | undefined => {
    const failure = failureBySession.get(key)
    if (failure === undefined) return undefined
    if (now() >= failure.until) {
      failureBySession.delete(key)
      return undefined
    }
    return failure.reason
  }

  const hold = (key: string, registration: TelegramRegistration, expiresIn: unknown): void => {
    dropHeld(key)
    if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) return
    const life = Math.min(expiresIn * 1000, BROKER_MAX_LIFE_MS)
    const entry: Held = { registration, expiresAt: now() + life, cancel: undefined }
    heldBySession.set(key, entry)
    const cancel = later(() => {
      if (heldBySession.get(key) === entry) dropHeld(key)
    }, life)
    if (heldBySession.get(key) === entry) entry.cancel = cancel
    else cancel()
  }

  const completeAsk = (key: string, record: InFlight, outcome: AskOutcome): void => {
    if (record.done) return
    record.done = true
    const cancelTimer = record.cancelTimer
    record.cancelTimer = undefined
    if (cancelTimer !== undefined) cancelTimer()
    if (inflightBySession.get(key) === record) inflightBySession.delete(key)
    let answer: SharedRegistrationAnswer
    if (outcome.kind === "registration") {
      cancelRetry()
      retryIndex = 0
      hold(key, outcome.registration, outcome.expiresIn)
      failureBySession.delete(key)
      lastBrokerReason = undefined
      answer = { registration: outcome.registration, route: "broker" }
      setExpected(true)
    } else {
      dropHeld(key)
      failureBySession.set(key, { reason: outcome.kind, until: now() + BROKER_RETRY_MS })
      lastBrokerReason = outcome.kind
      answer = { reason: outcome.kind }
      setExpected(false)
      scheduleRetry()
    }
    record.answer = answer
    const waiters = [...record.waiters]
    record.waiters.clear()
    for (const waiter of waiters) waiter.settle(answer)
  }

  const abandonAsk = (key: string, record: InFlight): void => {
    if (record.done) return
    record.done = true
    const cancelTimer = record.cancelTimer
    record.cancelTimer = undefined
    if (cancelTimer !== undefined) cancelTimer()
    if (inflightBySession.get(key) === record) inflightBySession.delete(key)
    record.controller.abort()
    record.waiters.clear()
  }

  const startAsk = (
    key: string,
    sessionID: string | undefined,
    askBroker: (signal: AbortSignal, sessionID?: string) => Promise<ConnectorTokenResult>,
  ): InFlight => {
    const record: InFlight = {
      controller: new AbortController(),
      waiters: new Set(),
      cancelTimer: undefined,
      done: false,
      answer: undefined,
    }
    inflightBySession.set(key, record)
    const controller = record.controller
    record.cancelTimer = later(() => {
      controller.abort()
      completeAsk(key, record, { kind: "unavailable" })
    }, BROKER_WAIT_MS)
    let raw: Promise<ConnectorTokenResult>
    try {
      raw = Promise.resolve(askBroker(controller.signal, sessionID))
    } catch {
      raw = Promise.reject(new Error("the broker ask threw"))
    }
    Promise.resolve(raw).then(
      (value) => {
        if (record.done) return
        let outcome: AskOutcome
        try {
          outcome = interpret(value)
        } catch {
          outcome = { kind: "unavailable" }
        }
        completeAsk(key, record, outcome)
      },
      () => {
        if (!record.done) completeAsk(key, record, { kind: "unavailable" })
      },
    )
    return record
  }

  const join = (key: string, record: InFlight, signal: AbortSignal | undefined): Promise<SharedRegistrationAnswer> => {
    if (record.done) return Promise.resolve(record.answer ?? { reason: "unavailable" })
    if (signal?.aborted === true) return Promise.resolve({ reason: "unavailable" })
    return new Promise<SharedRegistrationAnswer>((resolve) => {
      let waiter: Waiter
      const cleanup = (): void => {
        signal?.removeEventListener("abort", onAbort)
      }
      const onAbort = (): void => {
        if (record.done) return
        record.waiters.delete(waiter)
        cleanup()
        if (record.waiters.size === 0) abandonAsk(key, record)
        resolve({ reason: "unavailable" })
      }
      waiter = {
        settle: (answer) => {
          cleanup()
          resolve(answer)
        },
      }
      record.waiters.add(waiter)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  const resolve: SharedRegistrationSource["resolve"] = async (signal, sessionID) => {
    if (disposed) return { reason: "unavailable" }
    if (envResult.registration !== undefined) {
      return { registration: envResult.registration, route: "environment" }
    }
    if (envResult.problem !== undefined) return { reason: "absent" }
    if (ask === undefined) return { reason: "absent" }
    const activeSessionID = typeof sessionID === "string" && sessionID !== "" ? sessionID : currentSessionID()
    const key = activeSessionID ?? ""
    const heldRegistration = freshHeld(key)
    if (heldRegistration !== undefined) return { registration: heldRegistration, route: "broker" }
    const remembered = freshFailure(key)
    if (remembered !== undefined) return { reason: remembered }
    if (signal?.aborted === true) return { reason: "unavailable" }
    let record = inflightBySession.get(key)
    if (record === undefined) record = startAsk(key, activeSessionID, ask)
    return join(key, record, signal)
  }

  scheduleRetry = (): void => {
    if (disposed || lastExpected) return
    if (retryCancel !== undefined) return
    if (retryIndex >= BROKER_BACKGROUND_RETRY_MS.length) return
    const delay = BROKER_BACKGROUND_RETRY_MS[retryIndex]
    if (delay === undefined) return
    retryIndex += 1
    retryCancel = later(() => {
      retryCancel = undefined
      if (disposed) return
      failureBySession.delete("")
      void resolve().catch(() => undefined)
    }, delay)
  }

  const expected = (): boolean => {
    if (
      !disposed &&
      ask !== undefined &&
      envResult.registration === undefined &&
      envResult.problem === undefined
    ) {
      const heldRegistration = freshHeld("")
      const remembered = freshFailure("")
      if (heldRegistration === undefined && remembered === undefined && inflightBySession.get("") === undefined) {
        void resolve().catch(() => undefined)
      }
    }
    return lastExpected
  }

  const problems = (): readonly string[] => {
    if (envResult.problem !== undefined) return [envResult.problem]
    if (lastBrokerReason === "malformed") return [BROKER_MALFORMED]
    return []
  }

  const dispose = (): void => {
    disposed = true
    cancelRetry()
    retryIndex = 0
    dropHeld()
    failureBySession.clear()
    const records = [...inflightBySession.values()]
    inflightBySession.clear()
    for (const record of records) {
      record.done = true
      const cancelTimer = record.cancelTimer
      record.cancelTimer = undefined
      if (cancelTimer !== undefined) cancelTimer()
      record.controller.abort()
      const waiters = [...record.waiters]
      record.waiters.clear()
      for (const waiter of waiters) waiter.settle({ reason: "unavailable" })
    }
  }

  return { resolve, expected, problems, dispose }
}
