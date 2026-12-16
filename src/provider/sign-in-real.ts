/**
 * The real phone and login-code sign-in over the bundled Telegram client, with the optional two-step password.
 *
 * Sign-in begins by sending one code, then finishes with one sign-in call and, only when Telegram asks, one two-step
 * check. A wrong code keeps the open client for another try; every other failure and every cancel closes it. A cancel
 * starts closing the client and settles at once without waiting for the network, and a finish pending at that moment
 * rejects with the attempt-expired refusal. When a sign-in or password check wins a session after cancel, the adapter
 * signs that session out once and closes the client before discarding it; no session is exported or returned.
 */
import type { SentCode, User } from "@mtcute/core"
import { RefusalError } from "../errors.ts"
import { openLibraryClient, type ClientOpener, type LibraryClient } from "./client.ts"
import { failureOf, isSessionGone, rpcNameOf } from "./failures.ts"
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

/** Options for the real sign-in adapter. */
export interface RealSignInOptions {
  readonly open?: ClientOpener
  readonly openClient?: ClientOpener
  readonly createClient?: ClientOpener
  readonly client?: ClientOpener | LibraryClient
  readonly shared?: TelegramRegistration
  readonly dropSession?: (session: string) => void | Promise<void>
}

/** The real sign-in port with a dispose that closes every open attempt. */
export interface RealSignIn {
  readonly signIn: TelegramSignIn
  dispose(): Promise<void>
}

function openerOf(options: RealSignInOptions): ClientOpener {
  const held = options.open ?? options.openClient ?? options.createClient
  if (held !== undefined) return held
  const client = options.client
  if (typeof client === "function") return client
  if (client !== undefined) return () => client
  return openLibraryClient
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

function registrationKind(options: RealSignInOptions, registration: TelegramRegistration): "own" | "shared" {
  const shared = options.shared
  if (shared !== undefined && shared.id === registration.id && shared.hash === registration.hash) return "shared"
  return "own"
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
  readonly waiters: Set<(error: unknown) => void>
  readonly active: Set<(error: unknown) => void>
  closing: Promise<void> | undefined
  closed: boolean
  cancelled: boolean
  authenticated: boolean
  signOutStarted: boolean
}

/** Build the real sign-in adapter. */
export function createRealSignIn(options: RealSignInOptions = {}): RealSignIn {
  const open = openerOf(options)
  const attempts = new Set<AttemptState>()
  let disposed = false
  let disposal: Promise<void> | undefined

  const startClose = (state: AttemptState): void => {
    if (state.closing !== undefined) return
    state.closing = destroyNow(state.client)
  }

  const close = async (state: AttemptState): Promise<void> => {
    startClose(state)
    if (state.closing !== undefined) await state.closing
  }

  const startSignOut = (state: AttemptState): void => {
    if (state.signOutStarted) return
    state.signOutStarted = true
    const task = (async () => {
      try {
        await state.client.logOut()
      } catch {
        // Signing out a session won after cancel is best effort and never reaches the caller.
      }
      startClose(state)
      if (state.closing !== undefined) {
        try {
          await state.closing
        } catch {
          // Closing never throws.
        }
      }
    })()
    void task.then(
      () => undefined,
      () => undefined,
    )
  }

  const fail = (error: unknown, signal: AbortSignal | undefined, kind: "own" | "shared") =>
    failureOf(error, {
      signIn: true,
      registrationKind: kind,
      ...(signal === undefined ? {} : { signal }),
    })

  const stoppedFailure = (signal: AbortSignal | undefined) =>
    failureOf(undefined, { signIn: true, ...(signal === undefined ? {} : { signal }) })

  const watchServerCall = <T>(
    state: AttemptState,
    raw: Promise<T>,
    signal: AbortSignal | undefined,
    rejectOnCancel: boolean,
  ): Promise<T> => {
    // A late success after cancel must sign the newly won session out once, even though finish already rejected.
    raw.then(
      () => {
        state.authenticated = true
        if (state.cancelled) startSignOut(state)
      },
      () => undefined,
    )
    return new Promise<T>((resolve, reject) => {
      let done = false
      const cleanup = (): void => {
        state.waiters.delete(cancelCall)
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
          if (state.authenticated) startSignOut(state)
          startClose(state)
        }
        finishReject(stoppedFailure(signal))
      }
      state.active.add(cancelCall)
      if (rejectOnCancel) state.waiters.add(cancelCall)
      if (aborted(signal)) {
        onAbort()
        return
      }
      if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true })
      raw.then(
        (value) => {
          if (done) return
          if (state.closed || state.cancelled) {
            if (state.authenticated) startSignOut(state)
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
      const kind = registrationKind(options, registration)
      let client: LibraryClient
      try {
        client = await open(registration)
      } catch (error) {
        throw fail(error, signal, kind)
      }
      if (disposed) {
        await destroyNow(client)
        throw shuttingDown()
      }
      if (aborted(signal)) {
        await destroyNow(client)
        throw stoppedFailure(signal)
      }
      let sent: SentCode | User
      try {
        sent = await client.sendCode({ phone, ...(signal === undefined ? {} : { abortSignal: signal }) })
      } catch (error) {
        await destroyNow(client)
        throw fail(error, signal, kind)
      }
      if (disposed) {
        await destroyNow(client)
        throw shuttingDown()
      }
      if (aborted(signal)) {
        await destroyNow(client)
        throw stoppedFailure(signal)
      }
      let phoneCodeHash: string
      let delivery: CodeDelivery
      try {
        if (!isSentCode(sent)) throw unsupportedStep()
        phoneCodeHash = sent.phoneCodeHash
        delivery = deliveryOf(sent)
      } catch (error) {
        await destroyNow(client)
        throw fail(error, signal, kind)
      }
      const state: AttemptState = {
        client,
        phone,
        phoneCodeHash,
        delivery,
        registrationKind: kind,
        waiters: new Set(),
        active: new Set(),
        closing: undefined,
        closed: false,
        cancelled: false,
        authenticated: false,
        signOutStarted: false,
      }
      attempts.add(state)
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
              false,
            )
          } catch (error) {
            if (state.closed || state.cancelled) {
              if (state.authenticated) startSignOut(state)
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
                  false,
                )
              } catch (passwordError) {
                if (state.closed || state.cancelled) {
                  if (state.authenticated) startSignOut(state)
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
          if (state.closed || state.cancelled || disposed) {
            if (state.authenticated) startSignOut(state)
            startClose(state)
            throw attemptExpired()
          }
          let session: string
          try {
            session = await watchServerCall(state, client.exportSession(), finishSignal, true)
          } catch (error) {
            if (state.closed || state.cancelled) {
              if (state.authenticated) startSignOut(state)
              if (aborted(finishSignal)) throw stoppedFailure(finishSignal)
              throw attemptExpired()
            }
            const mapped = fail(error, finishSignal, state.registrationKind)
            state.closed = true
            attempts.delete(state)
            await close(state)
            throw mapped
          }
          if (state.closed || state.cancelled || disposed) {
            if (state.authenticated) startSignOut(state)
            startClose(state)
            throw attemptExpired()
          }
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
          if (state.authenticated) startSignOut(state)
          startClose(state)
          for (const waiter of [...state.waiters]) waiter(attemptExpired())
          state.waiters.clear()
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
      const kind = registrationKind(options, registration)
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
      let failure: unknown
      try {
        if (aborted(signal)) {
          failure = stoppedFailure(signal)
        } else {
          await client.logOut()
        }
      } catch (error) {
        if (!isSessionGone(error)) failure = fail(error, signal, kind)
      } finally {
        await destroyNow(client)
      }
      if (failure !== undefined) throw failure
    },
  }

  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal
    disposed = true
    disposal = (async () => {
      const openAttempts = [...attempts]
      attempts.clear()
      for (const state of openAttempts) {
        if (state.closed) continue
        state.closed = true
        state.cancelled = true
        if (state.authenticated) startSignOut(state)
        startClose(state)
        for (const waiter of [...state.waiters]) waiter(attemptExpired())
        for (const waiter of [...state.active]) waiter(attemptExpired())
        state.waiters.clear()
        state.active.clear()
      }
    })()
    return disposal
  }

  return { signIn, dispose }
}

export function createSignInReal(options: RealSignInOptions = {}): RealSignIn {
  return createRealSignIn(options)
}
