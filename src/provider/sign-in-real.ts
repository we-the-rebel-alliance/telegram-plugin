/**
 * The real phone and login-code sign-in over the bundled Telegram client, with the optional two-step password.
 *
 * Sign-in begins by sending one code, then finishes with one sign-in call and, only when Telegram asks, one two-step
 * check. A wrong code keeps the plugin's open client for another try, though OpenCode ends its attempt; every other
 * failure and every cancel closes it. A cancel rejects a pending finish at once with the attempt-expired refusal. If no
 * server call is in flight it starts closing the client at once; otherwise it waits for that call, signs a won session
 * out once on the still-open client, then closes it. CANCEL_GRACE_MS bounds both that sign-out and the standalone
 * sign-out used by a credential revoke, destroying the client when logOut settles or at the deadline; the standalone
 * sign-out also rejects at that deadline with the could-not-be-reached refusal, because the session may still be signed
 * in at Telegram. No session is exported or returned after a cancel.
 */
import type { SentCode, User } from "@mtcute/core"
import type { ErrorCode, SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { cutText, oneLine } from "../cut.ts"
import { failure, RefusalError } from "../errors.ts"
import { screenedText } from "../handlers/screen.ts"
import { openClient, type ClientOpener, type LibraryClient } from "./client.ts"
import { connectionFailure, failureOf, isSessionGone, rpcNameOf, safeRpcName } from "./failures.ts"
import {
  phoneOf,
  registrationOf,
  type CodeDelivery,
  type SignInAttempt,
  type TelegramRegistration,
  type TelegramSignIn,
} from "./sign-in.ts"
import { attemptExpired, isWrongCode, passwordNeeded, shuttingDown, unsupportedStep } from "./telegram.ts"
import { userOf } from "./adapter.ts"

/** How long a cancelled attempt waits for its in-flight server call before closing the client anyway, in ms. */
export const CANCEL_GRACE_MS = 30 * 1000
/** How long a sign-in start waits for a popup service notification after a 406 refusal, in ms. */
export const NOTICE_WAIT_MS = 3 * 1000
/** How long a sign-in start may take to open the client and send the code, in ms. */
export const BEGIN_DEADLINE_MS = 30 * 1000

const INVISIBLE = /\p{Cf}/gu
const DIGIT = /^\p{Nd}$/u
const NUMBER_SEPARATOR = /^[\s.()[\]{}\-\u2010-\u2015\u2212]$/u
const OPENING = "([{"
const CLOSING = ")]}"

function isDigit(char: string): boolean {
  return DIGIT.test(char)
}

function isSeparator(char: string): boolean {
  return NUMBER_SEPARATOR.test(char)
}

function isOpening(char: string): boolean {
  return OPENING.includes(char)
}

function isClosing(char: string): boolean {
  return CLOSING.includes(char)
}

/** Mask number runs of four or more digits, including runs split by spaces, dots, dashes or brackets. */
function maskNumbers(text: string): string {
  const chars = [...text]
  const out: string[] = []
  let index = 0
  while (index < chars.length) {
    const char = chars[index]
    if (char === undefined || !isDigit(char)) {
      if (char !== undefined) out.push(char)
      index += 1
      continue
    }
    let digits = 1
    let end = index + 1
    let scan = end
    while (scan < chars.length) {
      const next = chars[scan] ?? ""
      if (isDigit(next)) {
        digits += 1
        scan += 1
        end = scan
        continue
      }
      if (!isSeparator(next)) break
      let after = scan
      while (after < chars.length && isSeparator(chars[after] ?? "")) after += 1
      const following = chars[after]
      if (following === undefined || !isDigit(following)) break
      scan = after
    }
    if (digits < 4) {
      out.push(...chars.slice(index, end))
      index = end
      continue
    }
    let start = index
    let opens = 0
    while (start > 0 && isOpening(chars[start - 1] ?? "")) {
      start -= 1
      opens += 1
    }
    for (let count = 0; count < opens; count += 1) out.pop()
    for (let at = start; at < end; at += 1) {
      const part = chars[at] ?? ""
      if (isOpening(part)) opens += 1
      else if (isClosing(part)) opens = Math.max(0, opens - 1)
    }
    while (end < chars.length && opens > 0 && isClosing(chars[end] ?? "")) {
      end += 1
      opens -= 1
    }
    out.push("[number]")
    index = end
  }
  return out.join("")
}

/**
 * Clean one service-notification sentence for a refusal: one line, no invisible format controls, single quotes,
 * number runs masked, secrets screened, and at most 200 characters without splitting a surrogate pair.
 */
export function cleanNotice(value: string): string {
  const flattened = oneLine(value.replace(INVISIBLE, ""), Number.MAX_SAFE_INTEGER)
  const quoted = flattened.replaceAll('"', "'")
  const masked = maskNumbers(quoted)
  return cutText(screenedText(masked), 200)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function updatesIn(container: unknown): readonly unknown[] {
  if (!isRecord(container)) return []
  switch (container["_"]) {
    case "updateServiceNotification":
      return [container]
    case "updateShort":
      return [container["update"]]
    case "updates":
    case "updatesCombined": {
      const updates = container["updates"]
      return Array.isArray(updates) ? (updates as readonly unknown[]) : []
    }
    default:
      return []
  }
}

function noticeIn(container: unknown): string | undefined {
  for (const update of updatesIn(container)) {
    if (!isRecord(update)) continue
    if (update["_"] !== "updateServiceNotification") continue
    if (update["popup"] !== true) continue
    const message = update["message"]
    if (typeof message !== "string") continue
    const text = cleanNotice(message)
    if (text !== "") return text
  }
  return undefined
}

function restate(error: SourceError, what: string): SourceError {
  const details: {
    retryAfterSec?: number
    account?: string
    shortfall?: NonNullable<RefusalError["shortfall"]>
  } = {}
  if (error.retryAfterSec !== undefined) details.retryAfterSec = error.retryAfterSec
  if (error instanceof RefusalError) {
    if (error.account !== undefined) details.account = error.account
    if (error.shortfall !== undefined) details.shortfall = error.shortfall
  }
  const next = failure(error.code as ErrorCode, what, error.next, details)
  if (error.gap !== undefined) Object.defineProperty(next, "gap", { value: error.gap, enumerable: true })
  return next
}

function namedRefusal(error: SourceError, rpcName: string | undefined): SourceError {
  const safe = rpcName === undefined ? undefined : safeRpcName(rpcName)
  if (safe === undefined) return error
  const suffix = ` (${safe})`
  if (error.what.endsWith(suffix)) return error
  return restate(error, `${error.what}${suffix}`)
}

function withNotice(error: SourceError, notice: string): SourceError {
  return restate(error, `${error.what} and said: "${notice}"`)
}

function errorCodeOf(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  for (const key of ["code", "errorCode"]) {
    const value = error[key]
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return undefined
}

interface BeginControl {
  shutdown(): void
}

/** Options for the real sign-in adapter. */
export interface RealSignInOptions {
  readonly open?: ClientOpener
  readonly dropSession?: (session: string) => void | Promise<void>
  readonly later?: (fn: () => void, ms: number) => () => void
}

/** The real sign-in port with a dispose that closes every open attempt. */
interface RealSignIn {
  readonly signIn: TelegramSignIn
  dispose(): Promise<void>
}

function defaultLater(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => {
    clearTimeout(timer)
  }
}

function destroyNow(client: LibraryClient): Promise<void> {
  try {
    return Promise.resolve(client.destroy()).then(
      () => undefined,
      () => undefined,
    )
  } catch {
    return Promise.resolve()
  }
}

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function deliveryOf(sent: SentCode): CodeDelivery {
  const type = sent.type
  switch (type) {
    case "app":
      return "telegram"
    case "sms":
    case "sms_word":
    case "sms_phrase":
      return "sms"
    case "call":
    case "flash_call":
    case "missed_call":
      return "call"
    case "email":
      return "email"
    case "email_required":
    case "firebase":
    case "fragment":
      throw unsupportedStep()
    default:
      return "other"
  }
}

function isSentCode(value: SentCode | User): value is SentCode {
  return "phoneCodeHash" in value && typeof value.phoneCodeHash === "string"
}

const WRONG_CODE_NAMES = new Set(["PHONE_CODE_INVALID", "PHONE_CODE_EMPTY", "PHONE_CODE_HASH_EMPTY"])

interface AttemptState {
  readonly client: LibraryClient
  readonly phone: string
  readonly phoneCodeHash: string
  readonly delivery: CodeDelivery
  readonly registrationKind: "own" | "shared"
  readonly active: Set<(error: unknown) => void>
  closing: Promise<void> | undefined
  closed: boolean
  cancelled: boolean
  authenticated: boolean
  signOutStarted: boolean
  signOutTask: Promise<void> | undefined
  inFlight: number
  cancelPending: boolean
  graceTimer: (() => void) | undefined
  forcedClose: boolean
}

/** Build the real sign-in adapter. */
export function createRealSignIn(options: RealSignInOptions = {}): RealSignIn {
  const open = options.open ?? openClient
  const later = options.later ?? defaultLater
  const attempts = new Set<AttemptState>()
  const states = new Set<AttemptState>()
  const begins = new Set<BeginControl>()
  const stopping = new Set<Promise<void>>()
  let disposed = false
  let disposal: Promise<void> | undefined

  const watchStop = (task: Promise<void>): void => {
    stopping.add(task)
    const clear = (): void => {
      stopping.delete(task)
    }
    void task.then(clear, clear)
  }

  const clearGrace = (state: AttemptState): void => {
    const cancel = state.graceTimer
    state.graceTimer = undefined
    cancel?.()
  }

  const startClose = (state: AttemptState): void => {
    if (state.closing !== undefined) return
    const closing = destroyNow(state.client)
    state.closing = closing
    watchStop(closing)
    const clear = (): void => {
      states.delete(state)
    }
    void closing.then(clear, clear)
  }

  const close = async (state: AttemptState): Promise<void> => {
    clearGrace(state)
    state.cancelPending = false
    startClose(state)
    if (state.closing !== undefined) await state.closing
  }

  const startSignOut = (state: AttemptState): Promise<void> => {
    if (state.signOutTask !== undefined) return state.signOutTask
    state.signOutStarted = true
    let cancelTimer: (() => void) | undefined
    const task = (async () => {
      const logout = (async () => {
        try {
          await state.client.logOut()
        } catch {
          // Signing out a session won after cancel is best effort and never reaches the caller.
        }
      })()
      let timedOut = false
      const deadline = new Promise<void>((resolve) => {
        cancelTimer = later(() => {
          timedOut = true
          startClose(state)
          resolve()
        }, CANCEL_GRACE_MS)
      })
      await Promise.race([logout, deadline])
      cancelTimer?.()
      if (!timedOut) startClose(state)
      if (state.closing !== undefined) {
        try {
          await state.closing
        } catch {
          // Closing never throws.
        }
      }
    })()
    state.signOutTask = task
    watchStop(task)
    return task
  }

  const finishStopped = (state: AttemptState): void => {
    if (state.closing !== undefined) return
    clearGrace(state)
    state.cancelPending = false
    if (state.authenticated && !state.signOutStarted) void startSignOut(state)
    else startClose(state)
  }

  const requestStop = (state: AttemptState): void => {
    if (state.closing !== undefined) return
    if (state.inFlight === 0) {
      finishStopped(state)
      return
    }
    if (state.cancelPending) return
    state.cancelPending = true
    state.graceTimer = later(() => {
      state.graceTimer = undefined
      state.forcedClose = true
      startClose(state)
    }, CANCEL_GRACE_MS)
  }

  const serverSettled = (state: AttemptState, won: boolean): void => {
    state.inFlight = Math.max(0, state.inFlight - 1)
    if (won && !state.forcedClose) state.authenticated = true
    if (!state.cancelPending || state.inFlight > 0 || state.forcedClose) return
    finishStopped(state)
  }

  const fail = (error: unknown, signal: AbortSignal | undefined, kind: "own" | "shared") =>
    failureOf(error, {
      signIn: true,
      registrationKind: kind,
      ...(signal === undefined ? {} : { signal }),
    })

  const stoppedFailure = (signal: AbortSignal | undefined) =>
    failureOf(undefined, { signIn: true, ...(signal === undefined ? {} : { signal }) })

  const watchServerCall = <T>(state: AttemptState, raw: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
    state.inFlight += 1
    // A late success after cancel must sign the newly won session out once, even though finish already rejected.
    raw.then(
      () => serverSettled(state, true),
      () => serverSettled(state, false),
    )
    return new Promise<T>((resolve, reject) => {
      let done = false
      const cleanup = (): void => {
        state.active.delete(cancelCall)
        signal?.removeEventListener("abort", onAbort)
      }
      const finishReject = (error: unknown): void => {
        if (done) return
        done = true
        cleanup()
        reject(error)
      }
      const finishResolve = (value: T): void => {
        if (done) return
        done = true
        cleanup()
        resolve(value)
      }
      const cancelCall = (error: unknown): void => {
        finishReject(error)
      }
      const onAbort = (): void => {
        if (done) return
        if (!state.closed) {
          state.closed = true
          state.cancelled = true
          attempts.delete(state)
          requestStop(state)
        }
        finishReject(stoppedFailure(signal))
      }
      state.active.add(cancelCall)
      if (aborted(signal)) {
        onAbort()
        return
      }
      if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true })
      raw.then(
        (value) => {
          if (done) return
          if (state.closed || state.cancelled) {
            finishReject(aborted(signal) ? stoppedFailure(signal) : attemptExpired())
          } else {
            finishResolve(value)
          }
        },
        (error: unknown) => {
          if (done) return
          if (state.closed || state.cancelled) {
            finishReject(aborted(signal) ? stoppedFailure(signal) : attemptExpired())
          } else {
            finishReject(error)
          }
        },
      )
    })
  }

  const startSignIn = (
    phone: string,
    registration: TelegramRegistration,
    kind: "own" | "shared",
    signal: AbortSignal | undefined,
  ): Promise<{ readonly client: LibraryClient; readonly phoneCodeHash: string; readonly delivery: CodeDelivery }> =>
    new Promise((resolve, reject) => {
      let settled = false
      let client: LibraryClient | undefined
      let closeRequested = false
      let closing: Promise<void> | undefined
      let deadlineCancel: (() => void) | undefined
      let noticeCancel: (() => void) | undefined
      let noticeListener: ((updates: unknown) => void) | undefined
      let notice: string | undefined
      let waiting: ((text: string | undefined) => void) | undefined
      let control: BeginControl | undefined

      const clearDeadline = (): void => {
        const cancel = deadlineCancel
        deadlineCancel = undefined
        cancel?.()
      }
      const clearNoticeTimer = (): void => {
        const cancel = noticeCancel
        noticeCancel = undefined
        cancel?.()
      }
      const removeListener = (): void => {
        const listener = noticeListener
        noticeListener = undefined
        if (listener !== undefined && client !== undefined) client.onServerUpdate.remove(listener)
      }
      const detachAbort = (): void => {
        if (signal !== undefined) signal.removeEventListener("abort", onAbort)
      }
      const requestClose = (): Promise<void> => {
        closeRequested = true
        if (closing !== undefined) return closing
        if (client === undefined) return Promise.resolve()
        const task = destroyNow(client)
        closing = task
        watchStop(task)
        return task
      }
      const removeControl = (): void => {
        if (control !== undefined) begins.delete(control)
      }
      const failBegin = (error: SourceError): void => {
        if (settled) return
        settled = true
        waiting = undefined
        clearDeadline()
        clearNoticeTimer()
        removeListener()
        detachAbort()
        removeControl()
        void requestClose()
        reject(error)
      }
      const onAbort = (): void => {
        if (settled) return
        failBegin(stoppedFailure(signal))
      }
      const complete = (value: {
        readonly client: LibraryClient
        readonly phoneCodeHash: string
        readonly delivery: CodeDelivery
      }): void => {
        if (settled) return
        settled = true
        waiting = undefined
        clearDeadline()
        clearNoticeTimer()
        removeListener()
        detachAbort()
        removeControl()
        resolve(value)
      }
      const mapFailure = (error: unknown): SourceError => {
        const base = fail(error, signal, kind)
        return namedRefusal(base, rpcNameOf(error))
      }
      const handleUpdates = (updates: unknown): void => {
        const text = noticeIn(updates)
        if (text === undefined || notice !== undefined) return
        notice = text
        const finish = waiting
        if (finish !== undefined) {
          waiting = undefined
          finish(text)
        }
      }
      const waitForNotice = (base: SourceError): void => {
        const settleWait = (text: string | undefined): void => {
          if (settled) return
          waiting = undefined
          clearNoticeTimer()
          failBegin(text === undefined ? base : withNotice(base, text))
        }
        if (notice !== undefined) {
          settleWait(notice)
          return
        }
        waiting = settleWait
        noticeCancel = later(() => {
          noticeCancel = undefined
          if (settled) return
          settleWait(undefined)
        }, NOTICE_WAIT_MS)
      }
      const handleReject = (error: unknown): void => {
        if (settled) return
        clearDeadline()
        const refusal = mapFailure(error)
        if (errorCodeOf(error) !== 406) {
          removeListener()
          failBegin(refusal)
          return
        }
        waitForNotice(refusal)
      }
      const handleSent = (opened: LibraryClient, sent: SentCode | User): void => {
        if (settled) return
        clearDeadline()
        removeListener()
        if (disposed) {
          failBegin(shuttingDown())
          return
        }
        if (aborted(signal)) {
          failBegin(stoppedFailure(signal))
          return
        }
        try {
          if (!isSentCode(sent)) throw unsupportedStep()
          const phoneCodeHash = sent.phoneCodeHash
          const delivery = deliveryOf(sent)
          complete({ client: opened, phoneCodeHash, delivery })
        } catch (error) {
          failBegin(fail(error, signal, kind))
        }
      }
      const onOpenError = (error: unknown): void => {
        if (settled) return
        failBegin(fail(error, signal, kind))
      }
      const onOpen = (opened: LibraryClient): void => {
        client = opened
        if (settled || closeRequested) {
          void requestClose()
          return
        }
        if (disposed) {
          failBegin(shuttingDown())
          return
        }
        if (aborted(signal)) {
          failBegin(stoppedFailure(signal))
          return
        }
        noticeListener = handleUpdates
        opened.onServerUpdate.add(handleUpdates)
        let sending: Promise<SentCode | User>
        try {
          sending = opened.sendCode({ phone, ...(signal === undefined ? {} : { abortSignal: signal }) })
        } catch (error) {
          handleReject(error)
          return
        }
        void Promise.resolve(sending).then(
          (sent) => {
            handleSent(opened, sent)
          },
          (error: unknown) => {
            handleReject(error)
          },
        )
      }
      control = {
        shutdown: () => {
          failBegin(shuttingDown())
        },
      }
      begins.add(control)
      if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true })
      deadlineCancel = later(() => {
        deadlineCancel = undefined
        if (settled) return
        failBegin(connectionFailure())
      }, BEGIN_DEADLINE_MS)
      if (disposed) {
        failBegin(shuttingDown())
        return
      }
      if (aborted(signal)) {
        failBegin(stoppedFailure(signal))
        return
      }
      let opened: LibraryClient | Promise<LibraryClient>
      try {
        opened = open(registration)
      } catch (error) {
        failBegin(fail(error, signal, kind))
        return
      }
      void Promise.resolve(opened).then(onOpen, onOpenError)
    })

  const signIn: TelegramSignIn = {
    async begin(input, signal) {
      if (disposed) throw shuttingDown()
      if (aborted(signal)) throw stoppedFailure(signal)
      let phone: string
      let registration: TelegramRegistration
      try {
        phone = phoneOf(input.phone)
        registration = registrationOf(input.registration)
      } catch (error) {
        throw failureOf(error, { signIn: true, ...(signal === undefined ? {} : { signal }) })
      }
      const kind = input.kind ?? "own"
      const { client, phoneCodeHash, delivery } = await startSignIn(phone, registration, kind, signal)
      const state: AttemptState = {
        client,
        phone,
        phoneCodeHash,
        delivery,
        registrationKind: kind,
        active: new Set(),
        closing: undefined,
        closed: false,
        cancelled: false,
        authenticated: false,
        signOutStarted: false,
        signOutTask: undefined,
        inFlight: 0,
        cancelPending: false,
        graceTimer: undefined,
        forcedClose: false,
      }
      attempts.add(state)
      states.add(state)
      const attempt: SignInAttempt = {
        delivery,
        async finish(answer, finishSignal) {
          if (state.closed || disposed) throw attemptExpired()
          if (aborted(finishSignal)) throw stoppedFailure(finishSignal)
          let user: User
          try {
            user = await watchServerCall(
              state,
              client.signIn({
                phone: state.phone,
                phoneCodeHash: state.phoneCodeHash,
                phoneCode: answer.code,
                ...(finishSignal === undefined ? {} : { abortSignal: finishSignal }),
              }),
              finishSignal,
            )
          } catch (error) {
            if (state.closed || state.cancelled) {
              if (aborted(finishSignal)) throw stoppedFailure(finishSignal)
              throw attemptExpired()
            }
            const name = rpcNameOf(error)
            const twoStep =
              name === "SESSION_PASSWORD_NEEDED" ||
              (error instanceof RefusalError &&
                error.code === "INPUT_INVALID" &&
                error.what === passwordNeeded().what)
            if (twoStep) {
              if (answer.password === undefined || answer.password === "") {
                state.closed = true
                attempts.delete(state)
                await close(state)
                throw passwordNeeded()
              }
              try {
                user = await watchServerCall(
                  state,
                  client.checkPassword({
                    password: answer.password,
                    ...(finishSignal === undefined ? {} : { abortSignal: finishSignal }),
                  }),
                  finishSignal,
                )
              } catch (passwordError) {
                if (state.closed || state.cancelled) {
                  if (aborted(finishSignal)) throw stoppedFailure(finishSignal)
                  throw attemptExpired()
                }
                const mapped = fail(passwordError, finishSignal, state.registrationKind)
                state.closed = true
                attempts.delete(state)
                await close(state)
                throw mapped
              }
            } else {
              const mapped = fail(error, finishSignal, state.registrationKind)
              const wrong = (name !== undefined && WRONG_CODE_NAMES.has(name)) || isWrongCode(error)
              if (wrong && !state.closed) throw mapped
              state.closed = true
              attempts.delete(state)
              await close(state)
              throw mapped
            }
          }
          if (state.closed || state.cancelled || disposed) throw attemptExpired()
          try {
            await client.stopUpdatesLoop()
          } catch {
            // The sign-in client's updates loop must not run; stopping it never fails the sign-in.
          }
          if (state.closed || state.cancelled || disposed) throw attemptExpired()
          let session: string
          try {
            session = await watchServerCall(state, client.exportSession(), finishSignal)
          } catch (error) {
            if (state.closed || state.cancelled) {
              if (aborted(finishSignal)) throw stoppedFailure(finishSignal)
              throw attemptExpired()
            }
            const mapped = fail(error, finishSignal, state.registrationKind)
            state.closed = true
            attempts.delete(state)
            await close(state)
            throw mapped
          }
          if (state.closed || state.cancelled || disposed) throw attemptExpired()
          let plainUser: ReturnType<typeof userOf>
          try {
            plainUser = userOf(user)
          } catch (error) {
            const mapped = fail(error, finishSignal, state.registrationKind)
            state.closed = true
            attempts.delete(state)
            await close(state)
            throw mapped
          }
          state.closed = true
          attempts.delete(state)
          await close(state)
          return { session, user: plainUser }
        },
        async cancel() {
          if (state.closed) return
          state.closed = true
          state.cancelled = true
          attempts.delete(state)
          for (const waiter of [...state.active]) waiter(attemptExpired())
          state.active.clear()
          requestStop(state)
        },
      }
      return attempt
    },

    async signOut(input, signal) {
      if (disposed) throw shuttingDown()
      let registration: TelegramRegistration
      try {
        registration = registrationOf(input.registration)
      } catch (error) {
        throw failureOf(error, { signIn: true, ...(signal === undefined ? {} : { signal }) })
      }
      if (aborted(signal)) throw stoppedFailure(signal)
      if (typeof input.session !== "string" || input.session.trim() === "") return
      const kind = input.kind ?? "own"
      try {
        await options.dropSession?.(input.session)
      } catch {
        // Dropping a live connection is best effort; the fresh session still signs out on Telegram.
      }
      if (disposed) throw shuttingDown()
      if (aborted(signal)) throw stoppedFailure(signal)
      let client: LibraryClient
      try {
        client = await open(registration, input.session)
      } catch (error) {
        throw fail(error, signal, kind)
      }
      if (disposed) {
        await destroyNow(client)
        throw shuttingDown()
      }
      const task = (async () => {
        let failure: unknown
        if (aborted(signal)) {
          failure = stoppedFailure(signal)
          await destroyNow(client)
        } else {
          let cancelTimer: (() => void) | undefined
          let destroyAtDeadline: Promise<void> | undefined
          let timedOut = false
          const logout = (async () => {
            try {
              await client.logOut()
            } catch (error) {
              if (!timedOut && !isSessionGone(error)) failure = fail(error, signal, kind)
            }
          })()
          const deadline = new Promise<void>((resolve) => {
            cancelTimer = later(() => {
              timedOut = true
              failure = connectionFailure()
              destroyAtDeadline = destroyNow(client)
              resolve()
            }, CANCEL_GRACE_MS)
          })
          await Promise.race([logout, deadline])
          cancelTimer?.()
          await (destroyAtDeadline ?? destroyNow(client))
        }
        if (failure !== undefined) throw failure
      })()
      watchStop(task)
      await task
    },
  }

  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal
    disposed = true
    disposal = (async () => {
      const openBegins = [...begins]
      begins.clear()
      for (const begin of openBegins) begin.shutdown()
      const openStates = [...states]
      attempts.clear()
      const waits: Promise<void>[] = []
      for (const state of openStates) {
        for (const waiter of [...state.active]) waiter(attemptExpired())
        state.active.clear()
        if (state.signOutTask !== undefined) {
          waits.push(state.signOutTask)
          continue
        }
        if (state.closing !== undefined) {
          waits.push(state.closing)
          continue
        }
        state.closed = true
        state.cancelled = true
        clearGrace(state)
        state.cancelPending = false
        if (state.authenticated) waits.push(startSignOut(state))
        else {
          startClose(state)
          if (state.closing !== undefined) waits.push(state.closing)
        }
      }
      await Promise.all([...new Set([...waits, ...stopping])].map((task) => task.catch(() => undefined)))
    })()
    return disposal
  }

  return { signIn, dispose }
}
