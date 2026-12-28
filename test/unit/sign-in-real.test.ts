import assert from "node:assert/strict"
import { test } from "node:test"
import { tl } from "@mtcute/core"
import { parseSourceError, SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure } from "../../src/errors.ts"
import type { LibraryClient } from "../../src/provider/client.ts"
import { connectionFailure, failureOf } from "../../src/provider/failures.ts"
import {
  BEGIN_DEADLINE_MS,
  CANCEL_GRACE_MS,
  cleanNotice,
  createRealSignIn,
  NOTICE_WAIT_MS,
  type RealSignInOptions,
} from "../../src/provider/sign-in-real.ts"
import type { TelegramUser } from "../../src/provider/port.ts"
import type { CodeDelivery, SignInAttempt, TelegramRegistration } from "../../src/provider/sign-in.ts"
import {
  attemptExpired,
  badPhone,
  badRegistration,
  codeExpired,
  needsSignIn,
  passwordNeeded,
  phoneNumberInvalid,
  shuttingDown,
  signInWait,
  unsupportedStep,
  wrongCode,
  wrongPassword,
} from "../../src/provider/telegram.ts"
import {
  FAKE_CODE,
  FAKE_PERSONAL_PHONE,
  FAKE_REGISTRATION_ONE,
  FAKE_REGISTRATION_TWO,
  TWO_STEP,
  WRONG_TWO_STEP,
  withTwoStep,
} from "../support/sign-in.ts"

const SESSION = "fake-session-1"
const MARKER = "library-private-marker"
const USER = {
  id: 1000001,
  firstName: "Ana",
  lastName: "Example",
  username: "anaexample",
  phoneNumber: FAKE_PERSONAL_PHONE,
}
const PLAIN_USER: TelegramUser = { id: "1000001", name: "Ana Example", username: "anaexample" }

const METHODS = [
  "sendCode",
  "signIn",
  "checkPassword",
  "exportSession",
  "logOut",
  "destroy",
  "startUpdatesLoop",
  "stopUpdatesLoop",
] as const
type StubMethod = (typeof METHODS)[number]
type OverrideName =
  | "sendCode"
  | "signIn"
  | "check"
  | "exportSession"
  | "logOut"
  | "destroy"
  | "startUpdatesLoop"
  | "stopUpdatesLoop"
type Handler = (...args: unknown[]) => unknown

interface Stub {
  readonly client: LibraryClient
  readonly calls: readonly { readonly method: StubMethod; readonly args: readonly unknown[] }[]
  callsOf(method: StubMethod): readonly { readonly method: StubMethod; readonly args: readonly unknown[] }[]
  updatesRunning(): boolean
  readonly serverUpdates: { emit(update: unknown): void; listeners(): number }
}

function stubClient(overrides: Partial<Record<OverrideName, Handler>> = {}): Stub {
  const calls: Array<{ readonly method: StubMethod; readonly args: readonly unknown[] }> = []
  let destroyed = false
  let updatesRunning = false
  const updateListeners = new Set<(update: unknown) => void>()
  const defaultSendCode: Handler = () => ({ type: "app", phoneCodeHash: "hash-1" })
  const defaultSignIn: Handler = () => USER
  const checkDefault: Handler = () => USER
  const defaultExport: Handler = async () => SESSION
  const defaultLogOut: Handler = async () => undefined
  const defaultDestroy: Handler = async () => undefined
  const defaultStart: Handler = () => {
    updatesRunning = true
  }
  const defaultStop: Handler = () => {
    updatesRunning = false
  }
  const handlers: Record<StubMethod, Handler> = {
    sendCode: overrides.sendCode ?? defaultSendCode,
    signIn: overrides.signIn ?? defaultSignIn,
    exportSession: overrides.exportSession ?? defaultExport,
    logOut: overrides.logOut ?? defaultLogOut,
    destroy: overrides.destroy ?? defaultDestroy,
    startUpdatesLoop: overrides.startUpdatesLoop ?? defaultStart,
    stopUpdatesLoop: overrides.stopUpdatesLoop ?? defaultStop,
  } as Record<StubMethod, Handler>
  handlers["checkPassword"] = overrides.check ?? checkDefault
  const client: Record<string, unknown> = {}
  client["onServerUpdate"] = {
    add: (listener: (update: unknown) => void) => {
      updateListeners.add(listener)
    },
    remove: (listener: (update: unknown) => void) => {
      updateListeners.delete(listener)
    },
  }
  for (const method of METHODS) {
    client[method] = async (...args: unknown[]) => {
      calls.push({ method, args })
      if (destroyed && method !== "destroy") throw new Error("client is destroyed")
      if (method === "destroy") {
        destroyed = true
        updatesRunning = false
      }
      const result = await handlers[method](...args)
      if ((method === "signIn" || method === "checkPassword") && !destroyed) updatesRunning = true
      return result
    }
  }
  return {
    client: client as unknown as LibraryClient,
    calls,
    callsOf: (method) => calls.filter((call) => call.method === method),
    updatesRunning: () => updatesRunning,
    serverUpdates: {
      emit: (update) => {
        for (const listener of [...updateListeners]) listener(update)
      },
      listeners: () => updateListeners.size,
    },
  }
}

function rpc(name: string, code = 400, extra: Readonly<Record<string, unknown>> = {}): Error {
  return Object.assign(new Error(MARKER), { code, text: name, ...extra })
}

function rpcNamed(error: SourceError, name: string): SourceError {
  return failure(
    error.code as Parameters<typeof failure>[0],
    `${error.what} (${name})`,
    error.next,
    error.retryAfterSec === undefined ? {} : { retryAfterSec: error.retryAfterSec },
  )
}

function serviceNotification(message: string, popup: boolean | undefined = true): unknown {
  return {
    _: "updateServiceNotification",
    ...(popup === undefined ? {} : { popup }),
    type: "PHONE_PASSWORD_FLOOD",
    message,
    media: { _: "messageMediaEmpty" },
    entities: [],
  }
}

function inShort(update: unknown): unknown {
  return { _: "updateShort", update, date: 0 }
}

function inUpdates(update: unknown): unknown {
  return { _: "updates", updates: [update], users: [], chats: [], date: 0, seq: 0 }
}

function inCombined(update: unknown): unknown {
  return { _: "updatesCombined", updates: [update], users: [], chats: [], date: 0, seqStart: 0, seq: 0 }
}

function assertRefusal(error: unknown, expected: SourceError): void {
  assert.ok(error instanceof SourceError, `expected ${expected.message}, got ${String(error)}`)
  assert.equal(error.code, expected.code)
  assert.equal(error.what, expected.what)
  assert.equal(error.next, expected.next)
  assert.equal(error.message, expected.message)
  assert.equal(error.message.includes(MARKER), false)
}

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    assert.equal(error.message.includes(MARKER), false)
    return error
  }
  assert.fail("the call answered")
}

function realWith(client: Stub, options: Partial<RealSignInOptions> = {}) {
  return createRealSignIn({ open: () => client.client, ...options })
}

function manualLater() {
  let next = 0
  const timers = new Map<number, { readonly fn: () => void; readonly ms: number }>()
  return {
    later: (fn: () => void, ms: number) => {
      next += 1
      const id = next
      timers.set(id, { fn, ms })
      return () => {
        timers.delete(id)
      }
    },
    run(ms: number): number {
      const due = [...timers.entries()].filter(([, timer]) => timer.ms === ms)
      for (const [id, timer] of due) {
        timers.delete(id)
        timer.fn()
      }
      return due.length
    },
    pending(ms?: number): number {
      if (ms === undefined) return timers.size
      return [...timers.values()].filter((timer) => timer.ms === ms).length
    },
  }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !predicate(); turn += 1) await Promise.resolve()
  assert.ok(predicate(), "the stub call did not arrive")
}

test("real begin validates before opening, normalizes the phone, sends one code and maps every delivery", async () => {
  const opened: Array<{ readonly registration: TelegramRegistration; readonly session: string | undefined }> = []
  let sends = 0
  const paramsSignal = new AbortController().signal
  const client = stubClient({
    sendCode: (params) => {
      sends += 1
      assert.deepEqual(params, { phone: "+9996610001", abortSignal: paramsSignal })
      return { type: "app", phoneCodeHash: "hash-1" }
    },
  })
  const real = createRealSignIn({
    open: (registration, session) => {
      opened.push({ registration, session })
      return client.client
    },
  })
  try {
    await refusalOf(() => real.signIn.begin({ phone: "hello", registration: FAKE_REGISTRATION_ONE }))
    await refusalOf(() =>
      real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: { id: 1, hash: "0".repeat(31) } as never }),
    )
    assert.equal(opened.length, 0)
    const attempt = await real.signIn.begin(
      { phone: " +999 661 0001 ", registration: FAKE_REGISTRATION_ONE },
      paramsSignal,
    )
    assert.equal(attempt.delivery, "telegram")
    assert.equal(opened.length, 1)
    assert.deepEqual(opened[0]?.registration, FAKE_REGISTRATION_ONE)
    assert.equal(opened[0]?.session, undefined)
    assert.equal(sends, 1)
    const sent = client.callsOf("sendCode")[0]?.args[0] as { readonly abortSignal?: AbortSignal }
    assert.equal(sent.abortSignal, paramsSignal)
    await attempt.cancel()
  } finally {
    await real.dispose()
  }

  const deliveries: ReadonlyArray<readonly [string, CodeDelivery | "unsupported"]> = [
    ["app", "telegram"],
    ["sms", "sms"],
    ["sms_word", "sms"],
    ["sms_phrase", "sms"],
    ["call", "call"],
    ["flash_call", "call"],
    ["missed_call", "call"],
    ["email", "email"],
    ["success", "other"],
    ["email_required", "unsupported"],
    ["firebase", "unsupported"],
    ["fragment", "unsupported"],
  ]
  for (const [type, expected] of deliveries) {
    const stub = stubClient({ sendCode: () => ({ type, phoneCodeHash: "hash-1" }) })
    const made = realWith(stub)
    try {
      if (expected === "unsupported") {
        const error = await refusalOf(() =>
          made.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }),
        )
        assertRefusal(error, unsupportedStep())
        assert.equal(stub.callsOf("destroy").length, 1)
        continue
      }
      const attempt = await made.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
      assert.equal(attempt.delivery, expected, type)
      await attempt.cancel()
    } finally {
      await made.dispose()
    }
  }
})

test("real begin refuses an already signed-in answer and maps library errors without leaking them", async () => {
  const already = stubClient({ sendCode: () => USER })
  const first = realWith(already)
  try {
    assertRefusal(
      await refusalOf(() => first.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })),
      unsupportedStep(),
    )
    assert.equal(already.callsOf("destroy").length, 1)
  } finally {
    await first.dispose()
  }

  const flood = tl.RpcError.fromTl({ _: "mt_rpc_error", errorCode: 420, errorMessage: "FLOOD_WAIT_30" })
  assert.equal(flood.text, "FLOOD_WAIT_%d")
  const failures: ReadonlyArray<readonly [Error, SourceError, "own" | "shared"]> = [
    [rpc("PHONE_NUMBER_INVALID"), phoneNumberInvalid(), "own"],
    [flood, rpcNamed(signInWait(30), "FLOOD_WAIT_X"), "own"],
    [rpc("API_ID_INVALID"), rpcNamed(badRegistration("own"), "API_ID_INVALID"), "own"],
    [rpc("API_ID_INVALID"), rpcNamed(badRegistration("shared"), "API_ID_INVALID"), "shared"],
    [rpc("PHONE_NUMBER_FLOOD"), rpcNamed(signInWait(86400), "PHONE_NUMBER_FLOOD"), "own"],
    [new Error(MARKER), failureOf(new Error(MARKER)), "own"],
  ]
  for (const [failure, expected, kind] of failures) {
    const stub = stubClient({
      sendCode: () => {
        throw failure
      },
    })
    const made = realWith(stub)
    try {
      const error = await refusalOf(() =>
        made.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE, kind }),
      )
      assertRefusal(error, expected)
      assert.equal(stub.callsOf("destroy").length, 1)
    } finally {
      await made.dispose()
    }
  }

  const failingOpen = createRealSignIn({
    open: () => {
      throw rpc("PHONE_NUMBER_INVALID")
    },
  })
  try {
    assertRefusal(
      await refusalOf(() => failingOpen.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })),
      phoneNumberInvalid(),
    )
  } finally {
    await failingOpen.dispose()
  }
})

test("real begin stops on a signal and closes a client that finishes opening after dispose", async () => {
  const controller = new AbortController()
  controller.abort()
  let opens = 0
  const opened = createRealSignIn({
    open: () => {
      opens += 1
      return stubClient().client
    },
  })
  try {
    const error = await refusalOf(() =>
      opened.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }, controller.signal),
    )
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "the call was stopped")
    assert.equal(opens, 0)
  } finally {
    await opened.dispose()
  }

  let release: (client: LibraryClient) => void = () => undefined
  const stub = stubClient()
  const real = createRealSignIn({
    open: () =>
      new Promise<LibraryClient>((resolve) => {
        release = resolve
      }),
  })
  const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
  await waitFor(() => release !== undefined)
  await real.dispose()
  release(stub.client)
  assertRefusal(await refusalOf(() => pending), shuttingDown())
  assert.equal(stub.callsOf("sendCode").length, 0)
  assert.equal(stub.callsOf("destroy").length, 1)
})

test("real finish signs in once, exports the session, maps the user, stops updates and closes the client", async () => {
  const stub = stubClient({
    signIn: () => ({ id: 1000001, firstName: "", lastName: null, username: null, phoneNumber: FAKE_PERSONAL_PHONE }),
  })
  const real = realWith(stub)
  const controller = new AbortController()
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const result = await attempt.finish({ code: FAKE_CODE }, controller.signal)
    assert.equal(result.session, SESSION)
    assert.deepEqual(result.user, { id: "1000001", name: "" })
    assert.equal(result.user.name.includes("99966"), false)
    assert.deepEqual(stub.callsOf("signIn")[0]?.args[0], {
      phone: FAKE_PERSONAL_PHONE,
      phoneCodeHash: "hash-1",
      phoneCode: FAKE_CODE,
      abortSignal: controller.signal,
    })
    assert.equal(stub.callsOf("signIn").length, 1)
    assert.equal(stub.callsOf("exportSession").length, 1)
    assert.equal(stub.callsOf("stopUpdatesLoop").length, 1)
    assert.equal(stub.updatesRunning(), false)
    assert.equal(stub.callsOf("logOut").length, 0)
    assert.equal(stub.callsOf("destroy").length, 1)
    await attempt.cancel()
    assert.equal(stub.callsOf("destroy").length, 1)
    assert.equal(stub.callsOf("logOut").length, 0)
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), attemptExpired())
  } finally {
    await real.dispose()
  }
})

test("real finish keeps the client for a wrong code, a later try the host does not offer", async () => {
  let tries = 0
  const stub = stubClient({
    signIn: () => {
      tries += 1
      if (tries === 1) throw rpc("PHONE_CODE_INVALID")
      return USER
    },
  })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    assertRefusal(await refusalOf(() => attempt.finish({ code: "11111" })), wrongCode())
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(stub.callsOf("logOut").length, 0)
    assert.equal(stub.callsOf("exportSession").length, 0)
    const result = await attempt.finish({ code: FAKE_CODE })
    assert.deepEqual(result.user, PLAIN_USER)
    assert.equal(stub.callsOf("signIn").length, 2)
    assert.equal(stub.callsOf("exportSession").length, 1)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }

  const direct = stubClient({
    signIn: () => {
      throw wrongCode()
    },
  })
  const directReal = realWith(direct)
  try {
    const attempt = await directReal.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    assertRefusal(await refusalOf(() => attempt.finish({ code: "11111" })), wrongCode())
    assert.equal(direct.callsOf("destroy").length, 0)
    await attempt.cancel()
    assert.equal(direct.callsOf("destroy").length, 1)
  } finally {
    await directReal.dispose()
  }
})

test("real finish runs one two-step check only when Telegram asks and maps password refusals", async () => {
  const check = (params: unknown): unknown => {
    assert.deepEqual(params, withTwoStep({}, TWO_STEP))
    return USER
  }
  const stub = stubClient({
    signIn: () => {
      throw rpc("SESSION_PASSWORD_NEEDED")
    },
    check,
  })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const result = await attempt.finish(withTwoStep({ code: FAKE_CODE }, TWO_STEP))
    assert.deepEqual(result.user, PLAIN_USER)
    assert.equal(stub.callsOf("checkPassword").length, 1)
    assert.equal(stub.callsOf("exportSession").length, 1)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }

  const missing = stubClient({
    signIn: () => {
      throw rpc("SESSION_PASSWORD_NEEDED")
    },
  })
  const missingReal = realWith(missing)
  try {
    const attempt = await missingReal.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), passwordNeeded())
    assert.equal(missing.callsOf("checkPassword").length, 0)
    assert.equal(missing.callsOf("destroy").length, 1)
  } finally {
    await missingReal.dispose()
  }

  const wrong = stubClient({
    signIn: () => {
      throw rpc("SESSION_PASSWORD_NEEDED")
    },
    check: () => {
      throw rpc("PASSWORD_HASH_INVALID")
    },
  })
  const wrongReal = realWith(wrong)
  try {
    const attempt = await wrongReal.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    assertRefusal(await refusalOf(() => attempt.finish(withTwoStep({ code: FAKE_CODE }, WRONG_TWO_STEP))), wrongPassword())
    assert.equal(wrong.callsOf("checkPassword").length, 1)
    assert.equal(wrong.callsOf("exportSession").length, 0)
    assert.equal(wrong.callsOf("logOut").length, 0)
    assert.equal(wrong.callsOf("destroy").length, 1)
  } finally {
    await wrongReal.dispose()
  }
})

test("real finish closes and maps other sign-in, password and export failures", async () => {
  const cases: ReadonlyArray<readonly [Partial<Record<OverrideName, Handler>>, SourceError, "signIn" | "checkPassword" | "export"]> = [
    [
      {
        signIn: () => {
          throw rpc("PHONE_CODE_EXPIRED")
        },
      },
      codeExpired(),
      "signIn",
    ],
    [
      {
        signIn: () => {
          throw rpc("SESSION_PASSWORD_NEEDED")
        },
        check: () => {
          throw new Error(MARKER)
        },
      },
      failureOf(new Error(MARKER)),
      "checkPassword",
    ],
    [
      {
        exportSession: () => {
          throw rpc("AUTH_KEY_UNREGISTERED", 401)
        },
      },
      needsSignIn("default"),
      "export",
    ],
  ]
  for (const [overrides, expected, stage] of cases) {
    const stub = stubClient(overrides)
    const real = realWith(stub)
    try {
      const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
      const answer = stage === "checkPassword" ? withTwoStep({ code: FAKE_CODE }, TWO_STEP) : { code: FAKE_CODE }
      const error = await refusalOf(() => attempt.finish(answer))
      if (stage === "export") {
        assert.equal(error.code, "NEEDS_SIGN_IN")
      } else {
        assertRefusal(error, expected)
      }
      assert.equal(stub.callsOf("logOut").length, 0)
      assert.equal(stub.callsOf("destroy").length, 1)
      assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), attemptExpired())
    } finally {
      await real.dispose()
    }
  }
})

test("a cancelled finish rejects at once, destroys at CANCEL_GRACE_MS when the call never settles, and destroy happens only at the deadline", async () => {
  const gate = new Promise<never>(() => undefined)
  let deadline: (() => void) | undefined
  let delay: number | undefined
  const stub = stubClient({ signIn: () => gate })
  const real = createRealSignIn({
    open: () => stub.client,
    later: (fn, ms) => {
      delay = ms
      deadline = fn
      return () => {
        if (deadline === fn) deadline = undefined
      }
    },
  })
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    let settled = false
    const cancelling = attempt.cancel().then(() => {
      settled = true
    })
    const error = await refusalOf(() => pending)
    assertRefusal(error, attemptExpired())
    for (let turn = 0; turn < 20 && !settled; turn += 1) await Promise.resolve()
    assert.equal(settled, true)
    assert.equal(delay, CANCEL_GRACE_MS)
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(stub.callsOf("logOut").length, 0)
    assert.equal(stub.callsOf("exportSession").length, 0)
    assert.ok(deadline !== undefined)
    deadline()
    assert.equal(stub.callsOf("destroy").length, 1)
    assert.equal(stub.callsOf("logOut").length, 0)
    await cancelling
    await attempt.cancel()
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("a cancelled finish whose sign-in rejects destroys the open client without signing out", async () => {
  let rejectSignIn: (error: unknown) => void = () => undefined
  const gate = new Promise<never>((_resolve, reject) => {
    rejectSignIn = reject
  })
  const stub = stubClient({ signIn: () => gate })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    await attempt.cancel()
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    assert.equal(stub.callsOf("destroy").length, 0)
    rejectSignIn(rpc("AUTH_RESTART"))
    await waitFor(() => stub.callsOf("destroy").length === 1)
    assert.equal(stub.callsOf("logOut").length, 0)
    assert.equal(stub.callsOf("exportSession").length, 0)
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), attemptExpired())
  } finally {
    await real.dispose()
  }
})

test("a cancelled finish that wins at Telegram signs out once on the open client before destroy, keeps no session and rejects attempt expired", async () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const order: string[] = []
  const stub = stubClient({
    signIn: () => gate.then(() => USER),
    logOut: () => {
      order.push("logOut")
      return undefined
    },
    destroy: () => {
      order.push("destroy")
      return undefined
    },
  })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    let cancelResolved = false
    const cancelling = attempt.cancel().then(() => {
      cancelResolved = true
    })
    await cancelling
    assert.equal(cancelResolved, true)
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(stub.callsOf("logOut").length, 0)
    assert.equal(stub.callsOf("exportSession").length, 0)
    release()
    await waitFor(() => stub.callsOf("destroy").length === 1)
    assert.deepEqual(order, ["logOut", "destroy"])
    assert.equal(stub.callsOf("logOut").length, 1)
    assert.equal(stub.callsOf("exportSession").length, 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("a cancelled finish that wins destroys the client at CANCEL_GRACE_MS when logOut never settles", async () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const timing = manualLater()
  const stub = stubClient({
    signIn: () => gate.then(() => USER),
    logOut: () => new Promise(() => undefined),
  })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    await attempt.cancel()
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    release()
    await waitFor(() => stub.callsOf("logOut").length === 1)
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(timing.pending(CANCEL_GRACE_MS), 1)
    timing.run(CANCEL_GRACE_MS)
    await waitFor(() => stub.callsOf("destroy").length === 1)
  } finally {
    await real.dispose()
  }
})

test("a cancelled two-step check that wins signs out once before destroy, swallows its logOut error and rejects attempt expired", async () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const stub = stubClient({
    signIn: () => {
      throw rpc("SESSION_PASSWORD_NEEDED")
    },
    check: () => gate.then(() => USER),
    logOut: () => {
      throw new Error(MARKER)
    },
  })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish(withTwoStep({ code: FAKE_CODE }, TWO_STEP))
    await waitFor(() => stub.callsOf("checkPassword").length === 1)
    await attempt.cancel()
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    assert.equal(stub.callsOf("destroy").length, 0)
    release()
    await waitFor(() => stub.callsOf("destroy").length === 1)
    assert.equal(stub.callsOf("logOut").length, 1)
    assert.equal(stub.callsOf("exportSession").length, 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("real finish with an aborted signal stops, closes and signs out a late win", async () => {
  const controller = new AbortController()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const stub = stubClient({ signIn: () => gate.then(() => USER) })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE }, controller.signal)
    await waitFor(() => stub.callsOf("signIn").length === 1)
    controller.abort()
    const error = await refusalOf(() => pending)
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "the call was stopped")
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(stub.callsOf("exportSession").length, 0)
    release()
    await waitFor(() => stub.callsOf("destroy").length === 1)
    assert.equal(stub.callsOf("logOut").length, 1)
    assert.equal(stub.callsOf("exportSession").length, 0)
    assert.equal(stub.callsOf("destroy").length, 1)
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), attemptExpired())
  } finally {
    await real.dispose()
  }

  const pre = new AbortController()
  pre.abort()
  const stub2 = stubClient()
  const real2 = realWith(stub2)
  try {
    const attempt = await real2.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const error = await refusalOf(() => attempt.finish({ code: FAKE_CODE }, pre.signal))
    assert.equal(error.what, "the call was stopped")
    assert.equal(stub2.callsOf("signIn").length, 0)
    await attempt.cancel()
  } finally {
    await real2.dispose()
  }
})

test("real signOut validates, drops the live session, opens the stored one, logs out once and closes", async () => {
  const order: string[] = []
  const opened: Array<{ readonly registration: TelegramRegistration; readonly session: string | undefined }> = []
  const stub = stubClient({
    logOut: () => {
      order.push("logOut")
      return undefined
    },
  })
  const real = createRealSignIn({
    open: (registration, session) => {
      order.push("open")
      opened.push({ registration, session })
      return stub.client
    },
    dropSession: (session) => {
      order.push(`drop:${session}`)
    },
  })
  try {
    await refusalOf(() =>
      real.signIn.signOut({ session: SESSION, registration: { id: 0, hash: "0".repeat(32) } as never }),
    )
    await real.signIn.signOut({ session: "", registration: FAKE_REGISTRATION_ONE })
    assert.equal(opened.length, 0)
    await real.signIn.signOut({ session: SESSION, registration: FAKE_REGISTRATION_TWO })
    assert.deepEqual(opened, [{ registration: FAKE_REGISTRATION_TWO, session: SESSION }])
    assert.deepEqual(order, [`drop:${SESSION}`, "open", "logOut"])
    assert.equal(stub.callsOf("logOut").length, 1)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }

  const ended = stubClient({
    logOut: () => {
      throw rpc("SESSION_REVOKED", 401)
    },
  })
  const endedReal = realWith(ended)
  try {
    await endedReal.signIn.signOut({ session: SESSION, registration: FAKE_REGISTRATION_ONE })
    assert.equal(ended.callsOf("logOut").length, 1)
    assert.equal(ended.callsOf("destroy").length, 1)
  } finally {
    await endedReal.dispose()
  }

  const failure = stubClient({
    logOut: () => {
      throw rpc("FLOOD_WAIT_%d", 420, { seconds: 7 })
    },
  })
  const failing = createRealSignIn({
    open: () => failure.client,
    dropSession: () => {
      throw new Error(MARKER)
    },
  })
  try {
    assertRefusal(
      await refusalOf(() => failing.signIn.signOut({ session: SESSION, registration: FAKE_REGISTRATION_ONE })),
      signInWait(7),
    )
    assert.equal(failure.callsOf("logOut").length, 1)
    assert.equal(failure.callsOf("destroy").length, 1)
  } finally {
    await failing.dispose()
  }
})

test("real signOut uses the kind for a refused registration", async () => {
  const cases: ReadonlyArray<readonly [boolean, SourceError]> = [
    [true, badRegistration("shared")],
    [false, badRegistration("own")],
  ]
  for (const [shared, expected] of cases) {
    const stub = stubClient({
      logOut: () => {
        throw rpc("API_ID_INVALID")
      },
    })
    const real = realWith(stub)
    try {
      const error = await refusalOf(() =>
        real.signIn.signOut({
          session: SESSION,
          registration: FAKE_REGISTRATION_ONE,
          ...(shared ? { kind: "shared" as const } : {}),
        }),
      )
      assertRefusal(error, expected)
      assert.equal(stub.callsOf("destroy").length, 1)
    } finally {
      await real.dispose()
    }
  }
})

test("signOut rejects with the could-not-be-reached refusal and destroys the client at CANCEL_GRACE_MS when logOut never settles", async () => {
  const timing = manualLater()
  const stub = stubClient({ logOut: () => new Promise(() => undefined) })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const signingOut = real.signIn.signOut({ session: SESSION, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => stub.callsOf("logOut").length === 1)
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(timing.pending(CANCEL_GRACE_MS), 1)
    timing.run(CANCEL_GRACE_MS)
    assertRefusal(await refusalOf(() => signingOut), connectionFailure())
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("dispose rejects pending finishes, starts every close and waits for them", async () => {
  let releaseDestroy: (() => void) | undefined
  const stub = stubClient({
    signIn: () => new Promise(() => undefined),
    destroy: () =>
      new Promise<void>((resolve) => {
        releaseDestroy = resolve
      }),
  })
  const real = realWith(stub)
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    let disposed = false
    const disposing = real.dispose().then(() => {
      disposed = true
    })
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(disposed, false)
    assert.equal(stub.callsOf("destroy").length, 1)
    assert.ok(releaseDestroy !== undefined)
    releaseDestroy()
    await disposing
    assert.equal(disposed, true)
  } finally {
    await real.dispose()
  }
})

test("dispose waits for a bounded sign-out and destroys the client at CANCEL_GRACE_MS", async () => {
  const timing = manualLater()
  const stub = stubClient({
    signIn: () => USER,
    exportSession: () => new Promise(() => undefined),
    logOut: () => new Promise(() => undefined),
  })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("exportSession").length === 1)
    let disposed = false
    const disposing = real.dispose().then(() => {
      disposed = true
    })
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(disposed, false)
    assert.equal(timing.pending(CANCEL_GRACE_MS), 1)
    assert.equal(stub.callsOf("destroy").length, 0)
    timing.run(CANCEL_GRACE_MS)
    await disposing
    assert.equal(disposed, true)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("dispose closes a cancelled attempt whose server call never settles and clears its timer", async () => {
  const timing = manualLater()
  const stub = stubClient({ signIn: () => new Promise(() => undefined) })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const attempt = await real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    await attempt.cancel()
    assertRefusal(await refusalOf(() => pending), attemptExpired())
    assert.equal(timing.pending(CANCEL_GRACE_MS), 1)
    await real.dispose()
    assert.equal(stub.callsOf("destroy").length, 1)
    assert.equal(timing.pending(), 0)
  } finally {
    await real.dispose()
  }
})

test("real dispose closes every open attempt, refuses later calls and is idempotent", async () => {
  let release: (client: LibraryClient) => void = () => undefined
  const stub = stubClient()
  const real = createRealSignIn({
    open: () =>
      new Promise<LibraryClient>((resolve) => {
        release = resolve
      }),
  })
  const pendingSignOut = real.signIn.signOut({ session: SESSION, registration: FAKE_REGISTRATION_ONE })
  await waitFor(() => release !== undefined)
  const disposing = real.dispose()
  release(stub.client)
  assertRefusal(await refusalOf(() => pendingSignOut), shuttingDown())
  await disposing
  assert.equal(stub.callsOf("logOut").length, 0)
  assert.equal(stub.callsOf("destroy").length, 1)
  await real.dispose()
  assert.equal(stub.callsOf("destroy").length, 1)
  assertRefusal(
    await refusalOf(() => real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })),
    shuttingDown(),
  )
  assertRefusal(
    await refusalOf(() => real.signIn.signOut({ session: SESSION, registration: FAKE_REGISTRATION_ONE })),
    shuttingDown(),
  )

  let rejectSignIn: (error: unknown) => void = () => undefined
  const gate = new Promise<never>((_resolve, reject) => {
    rejectSignIn = reject
  })
  const openStub = stubClient({ signIn: () => gate })
  const second = realWith(openStub)
  const attempt = await second.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
  const pending = attempt.finish({ code: FAKE_CODE })
  await waitFor(() => openStub.callsOf("signIn").length === 1)
  await second.dispose()
  assert.equal(openStub.callsOf("destroy").length, 1)
  rejectSignIn(rpc("AUTH_RESTART"))
  assertRefusal(await refusalOf(() => pending), attemptExpired())
  await second.dispose()
  assert.equal(openStub.callsOf("destroy").length, 1)
})

test("cleanNotice keeps one line, removes invisible controls, changes quotes, masks digits, screens secrets and cuts", () => {
  assert.equal(cleanNotice("  one\n two\tthree  "), "one two three")
  assert.equal(cleanNotice("a\u202eb\u200bc\u200dd\ufeffe\u2066f\u2069"), "abcdef")
  assert.equal(cleanNotice('say "hi" now'), "say 'hi' now")
  assert.equal(cleanNotice("code 123 or 1234 or 12345"), "code 123 or [number] or [number]")
  assert.equal(cleanNotice("call 12 34 5678"), "call [number]")
  assert.equal(cleanNotice("a 12.34 b"), "a [number] b")
  assert.equal(cleanNotice("a 12-34 b"), "a [number] b")
  assert.equal(cleanNotice("a 12(34) b"), "a [number]) b")
  assert.equal(cleanNotice("a (1234) b"), "a ([number]) b")
  assert.equal(cleanNotice("phone +999 661 0001"), "phone +[number]")
  assert.equal(cleanNotice("code ١٢٣٤ and １２３４"), "code [number] and [number]")
  const shaped = ["ghp", "abcdefghijklmnop"].join("_")
  assert.equal(cleanNotice(`token ${shaped}`), "[redacted: possible token]")
  assert.equal(cleanNotice(" \n\u200b\t"), "")
  assert.equal(cleanNotice(""), "")
  const masked = cleanNotice(`${"a".repeat(190)} 1234567890`)
  assert.equal(masked, `${"a".repeat(190)} [number]`)
  assert.equal(masked.includes("1234"), false)
  const split = cleanNotice(`${"a".repeat(199)}😀`)
  assert.equal(split, "a".repeat(199))
  assert.equal(cleanNotice(`${"a".repeat(198)}😀${"b".repeat(10)}`), `${"a".repeat(198)}😀`)
})

test("begin uses a popup service notification that arrives before a 406 rejection and keeps the wait refusal", async () => {
  const timing = manualLater()
  const updates: { emit(update: unknown): void } = { emit: () => undefined }
  const stub = stubClient({
    sendCode: () => {
      updates.emit(inShort(serviceNotification('Please wait "soon" 1234')))
      throw rpc("PHONE_PASSWORD_FLOOD", 406)
    },
  })
  updates.emit = (update) => {
    stub.serverUpdates.emit(update)
  }
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const error = await refusalOf(() =>
      real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }),
    )
    assert.equal(error.code, "RATE_LIMITED")
    assert.equal(error.what, `${signInWait(86400).what} (PHONE_PASSWORD_FLOOD) and said: "Please wait 'soon' [number]"`)
    assert.equal(error.next, signInWait(86400).next)
    assert.equal(error.retryAfterSec, 86400)
    assert.equal(timing.pending(), 0)
    assert.equal(stub.serverUpdates.listeners(), 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
  assert.equal(stub.callsOf("destroy").length, 1)
})

test("begin waits for a popup service notification after a 406 rejection and accepts every container", async () => {
  const containers: ReadonlyArray<readonly [string, (update: unknown) => unknown]> = [
    ["updateShort", inShort],
    ["updates", inUpdates],
    ["updatesCombined", inCombined],
  ]
  for (const [name, wrap] of containers) {
    const timing = manualLater()
    const stub = stubClient({
      sendCode: () => {
        throw rpc("PHONE_NUMBER_INVALID", 406)
      },
    })
    const real = createRealSignIn({ open: () => stub.client, later: timing.later })
    try {
      const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
      await waitFor(() => timing.pending(NOTICE_WAIT_MS) === 1)
      assert.equal(stub.callsOf("destroy").length, 0, name)
      stub.serverUpdates.emit(wrap(serviceNotification("Phone +999 661 0001 is blocked")))
      const error = await refusalOf(() => pending)
      assert.equal(error.code, "INPUT_INVALID", name)
      assert.equal(error.what, `${phoneNumberInvalid().what} and said: "Phone +[number] is blocked"`, name)
      assert.equal(error.next, phoneNumberInvalid().next, name)
      assert.equal(timing.pending(), 0, name)
      assert.equal(stub.serverUpdates.listeners(), 0, name)
      assert.equal(stub.callsOf("destroy").length, 1, name)
    } finally {
      await real.dispose()
    }
    assert.equal(stub.callsOf("destroy").length, 1, name)
  }
})

test("begin waits at most NOTICE_WAIT_MS for a notification, ignores a non-popup one and accepts only popup true", async () => {
  const timing = manualLater()
  const stub = stubClient({
    sendCode: () => {
      throw rpc("PHONE_NUMBER_INVALID", 406)
    },
  })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => timing.pending(NOTICE_WAIT_MS) === 1)
    let settled = false
    void pending.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    stub.serverUpdates.emit(inUpdates(serviceNotification("not a popup", false)))
    stub.serverUpdates.emit(inUpdates(serviceNotification("\u200b", true)))
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(settled, false)
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(timing.pending(NOTICE_WAIT_MS), 1)
    timing.run(NOTICE_WAIT_MS)
    const error = await refusalOf(() => pending)
    assertRefusal(error, phoneNumberInvalid())
    assert.equal(timing.pending(), 0)
    assert.equal(stub.serverUpdates.listeners(), 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("begin waits for any 406 and names the RPC error once, while a 400 does not wait", async () => {
  const timing = manualLater()
  const update = stubClient({
    sendCode: () => {
      throw rpc("UPDATE_APP_TO_LOGIN", 406)
    },
  })
  const updating = createRealSignIn({ open: () => update.client, later: timing.later })
  try {
    const pending = updating.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => timing.pending(NOTICE_WAIT_MS) === 1)
    update.serverUpdates.emit(inShort(serviceNotification("Use the newer client")))
    const error = await refusalOf(() => pending)
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(
      error.what,
      `${unsupportedStep().what} (UPDATE_APP_TO_LOGIN) and said: "Use the newer client"`,
    )
    assert.equal(error.next, unsupportedStep().next)
    assert.equal(update.callsOf("destroy").length, 1)
  } finally {
    await updating.dispose()
  }

  const badTiming = manualLater()
  const bad = stubClient({
    sendCode: () => {
      bad.serverUpdates.emit(inShort(serviceNotification("must not be used")))
      throw rpc("API_ID_INVALID", 400)
    },
  })
  const badReal = createRealSignIn({ open: () => bad.client, later: badTiming.later })
  try {
    const error = await refusalOf(() =>
      badReal.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }),
    )
    assertRefusal(error, rpcNamed(badRegistration("own"), "API_ID_INVALID"))
    assert.equal(badTiming.pending(), 0)
    assert.equal(bad.serverUpdates.listeners(), 0)
    assert.equal(bad.callsOf("destroy").length, 1)
  } finally {
    await badReal.dispose()
  }
})

test("begin names an unknown RPC refusal once and leaves finish refusals without an RPC suffix", async () => {
  const timing = manualLater()
  const unknown = stubClient({
    sendCode: () => {
      throw rpc("SOME_NEW_REFUSAL", 400)
    },
  })
  const real = createRealSignIn({ open: () => unknown.client, later: timing.later })
  try {
    const error = await refusalOf(() =>
      real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }),
    )
    assertRefusal(error, failureOf(rpc("SOME_NEW_REFUSAL", 400), { signIn: true }))
    assert.equal(error.what, "Telegram refused the call (SOME_NEW_REFUSAL)")
    assert.equal(error.what.split("SOME_NEW_REFUSAL").length, 2)
    assert.equal(unknown.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }

  const finishStub = stubClient({
    signIn: () => {
      throw rpc("API_ID_INVALID", 400)
    },
  })
  const finished = realWith(finishStub)
  try {
    const attempt = await finished.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), badRegistration("own"))
    assert.equal(finishStub.callsOf("destroy").length, 1)
  } finally {
    await finished.dispose()
  }
})

test("begin refuses with connectionFailure at BEGIN_DEADLINE_MS while opening and closes a late opened client once", async () => {
  const timing = manualLater()
  let release: (client: LibraryClient) => void = () => undefined
  const stub = stubClient()
  const real = createRealSignIn({
    open: () =>
      new Promise<LibraryClient>((resolve) => {
        release = resolve
      }),
    later: timing.later,
  })
  try {
    const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => release !== undefined)
    assert.equal(timing.pending(BEGIN_DEADLINE_MS), 1)
    timing.run(BEGIN_DEADLINE_MS)
    const error = await refusalOf(() => pending)
    assertRefusal(error, connectionFailure())
    assert.equal(timing.pending(), 0)
    assert.equal(stub.callsOf("destroy").length, 0)
    release(stub.client)
    await waitFor(() => stub.callsOf("destroy").length === 1)
    assert.equal(stub.callsOf("sendCode").length, 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
  assert.equal(stub.callsOf("destroy").length, 1)
})

test("begin refuses at BEGIN_DEADLINE_MS during sendCode and ignores a late answer or rejection without unhandled rejection", async () => {
  for (const late of ["resolve", "reject"] as const) {
    const timing = manualLater()
    let resolveCode: (value: { readonly type: string; readonly phoneCodeHash: string }) => void = () => undefined
    let rejectCode: (error: unknown) => void = () => undefined
    const gate = new Promise<{ readonly type: string; readonly phoneCodeHash: string }>((resolve, reject) => {
      resolveCode = resolve
      rejectCode = reject
    })
    const stub = stubClient({ sendCode: () => gate })
    const real = createRealSignIn({ open: () => stub.client, later: timing.later })
    try {
      const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
      await waitFor(() => stub.callsOf("sendCode").length === 1)
      assert.equal(timing.pending(BEGIN_DEADLINE_MS), 1)
      timing.run(BEGIN_DEADLINE_MS)
      const error = await refusalOf(() => pending)
      assertRefusal(error, connectionFailure())
      assert.equal(stub.callsOf("destroy").length, 1)
      assert.equal(stub.serverUpdates.listeners(), 0)
      assert.equal(timing.pending(), 0)
      if (late === "resolve") resolveCode({ type: "app", phoneCodeHash: "hash-late" })
      else rejectCode(rpc("PHONE_PASSWORD_FLOOD", 406))
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
      assert.equal(stub.callsOf("destroy").length, 1)
      assert.equal(timing.pending(), 0)
    } finally {
      await real.dispose()
    }
    assert.equal(stub.callsOf("destroy").length, 1)
  }
})

test("abort during the notice wait refuses stopped promptly, clears the timer, removes the listener and closes once", async () => {
  const timing = manualLater()
  const controller = new AbortController()
  const stub = stubClient({
    sendCode: () => {
      throw rpc("PHONE_PASSWORD_FLOOD", 406)
    },
  })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const pending = real.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      controller.signal,
    )
    await waitFor(() => timing.pending(NOTICE_WAIT_MS) === 1)
    assert.equal(stub.callsOf("destroy").length, 0)
    controller.abort()
    const error = await refusalOf(() => pending)
    assertRefusal(error, failureOf(undefined, { signIn: true, signal: controller.signal }))
    assert.equal(timing.pending(), 0)
    assert.equal(stub.serverUpdates.listeners(), 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
  assert.equal(stub.callsOf("destroy").length, 1)
})

test("dispose during the notice wait refuses shutting down promptly and waits for the close once", async () => {
  const timing = manualLater()
  let releaseDestroy: (() => void) | undefined
  const stub = stubClient({
    sendCode: () => {
      throw rpc("PHONE_PASSWORD_FLOOD", 406)
    },
    destroy: () =>
      new Promise<void>((resolve) => {
        releaseDestroy = resolve
      }),
  })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => timing.pending(NOTICE_WAIT_MS) === 1)
    let disposed = false
    const disposing = real.dispose().then(() => {
      disposed = true
    })
    const error = await refusalOf(() => pending)
    assertRefusal(error, shuttingDown())
    assert.equal(timing.pending(), 0)
    assert.equal(stub.serverUpdates.listeners(), 0)
    assert.equal(stub.callsOf("destroy").length, 1)
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(disposed, false)
    assert.ok(releaseDestroy !== undefined)
    releaseDestroy()
    await disposing
    assert.equal(disposed, true)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("abort during open or sendCode settles promptly and closes a late client once", async () => {
  const opening = new AbortController()
  let releaseOpen: (client: LibraryClient) => void = () => undefined
  const openStub = stubClient()
  const opened = createRealSignIn({
    open: () =>
      new Promise<LibraryClient>((resolve) => {
        releaseOpen = resolve
      }),
  })
  try {
    const pending = opened.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      opening.signal,
    )
    await waitFor(() => releaseOpen !== undefined)
    opening.abort()
    const error = await refusalOf(() => pending)
    assertRefusal(error, failureOf(undefined, { signIn: true, signal: opening.signal }))
    releaseOpen(openStub.client)
    await waitFor(() => openStub.callsOf("destroy").length === 1)
    assert.equal(openStub.callsOf("sendCode").length, 0)
    assert.equal(openStub.callsOf("destroy").length, 1)
  } finally {
    await opened.dispose()
  }

  const sending = new AbortController()
  const sendStub = stubClient({ sendCode: () => new Promise(() => undefined) })
  const sent = createRealSignIn({ open: () => sendStub.client, later: manualLater().later })
  try {
    const pending = sent.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      sending.signal,
    )
    await waitFor(() => sendStub.callsOf("sendCode").length === 1)
    sending.abort()
    const error = await refusalOf(() => pending)
    assertRefusal(error, failureOf(undefined, { signIn: true, signal: sending.signal }))
    assert.equal(sendStub.callsOf("destroy").length, 1)
    assert.equal(sendStub.serverUpdates.listeners(), 0)
  } finally {
    await sent.dispose()
  }
})

test("dispose closes the client once at every microtask gap after the sendCode answer", async () => {
  for (let turns = 0; turns <= 10; turns += 1) {
    let resolveCode: (value: { readonly type: string; readonly phoneCodeHash: string }) => void = () => undefined
    let releaseDestroy: (() => void) | undefined
    const stub = stubClient({
      sendCode: () =>
        new Promise((resolve) => {
          resolveCode = resolve
        }),
      destroy: () =>
        new Promise<void>((resolve) => {
          releaseDestroy = resolve
        }),
    })
    const real = createRealSignIn({ open: () => stub.client, later: manualLater().later })
    const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => stub.callsOf("sendCode").length === 1)
    resolveCode({ type: "app", phoneCodeHash: "hash-1" })
    for (let turn = 0; turn < turns; turn += 1) await Promise.resolve()
    let disposed = false
    const disposing = real.dispose().then(() => {
      disposed = true
    })
    let outcome: { readonly attempt?: SignInAttempt; readonly error?: unknown } = {}
    try {
      try {
        outcome = { attempt: await pending }
      } catch (error) {
        outcome = { error }
      }
      assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
      assert.ok(releaseDestroy !== undefined, `turn ${turns}: dispose did not close the client`)
      for (let turn = 0; turn < 10 && !disposed; turn += 1) await Promise.resolve()
      assert.equal(disposed, false, `turn ${turns}: dispose did not wait for close`)
      releaseDestroy()
      await disposing
      assert.equal(disposed, true, `turn ${turns}`)
      assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
      const attempt = outcome.attempt
      if (attempt !== undefined) {
        assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), attemptExpired())
        await attempt.cancel()
      } else {
        assertRefusal(outcome.error, shuttingDown())
      }
      assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
    } finally {
      releaseDestroy?.()
      await disposing
      await real.dispose()
      assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
    }
  }
})

test("an abort while begin is pending rejects and closes once, while an abort after begin leaves the attempt live", async () => {
  let rejected = 0
  let live = 0
  for (let turns = 0; turns <= 10; turns += 1) {
    let resolveCode: (value: { readonly type: string; readonly phoneCodeHash: string }) => void = () => undefined
    const controller = new AbortController()
    const stub = stubClient({
      sendCode: () =>
        new Promise((resolve) => {
          resolveCode = resolve
        }),
    })
    const real = createRealSignIn({ open: () => stub.client, later: manualLater().later })
    const pending = real.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      controller.signal,
    )
    await waitFor(() => stub.callsOf("sendCode").length === 1)
    resolveCode({ type: "app", phoneCodeHash: "hash-1" })
    let outcome: { readonly attempt?: SignInAttempt; readonly error?: unknown } = {}
    const tracked = pending.then(
      (attempt) => {
        outcome = { attempt }
      },
      (error: unknown) => {
        outcome = { error }
      },
    )
    for (let turn = 0; turn < turns; turn += 1) await Promise.resolve()
    controller.abort()
    try {
      await tracked
      if (outcome.error !== undefined) {
        rejected += 1
        assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
        assertRefusal(outcome.error, failureOf(undefined, { signIn: true, signal: controller.signal }))
      } else {
        live += 1
        assert.equal(stub.callsOf("destroy").length, 0, `turn ${turns}`)
        const attempt = outcome.attempt
        assert.ok(attempt !== undefined, `turn ${turns}`)
        const result = await attempt.finish({ code: FAKE_CODE })
        assert.equal(result.session, SESSION, `turn ${turns}`)
        assert.equal(stub.callsOf("logOut").length, 0, `turn ${turns}`)
        assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
      }
    } finally {
      await real.dispose()
      assert.equal(stub.callsOf("destroy").length, 1, `turn ${turns}`)
    }
  }
  assert.ok(rejected > 0)
  assert.ok(live > 0)
})

test("an abort after begin returns leaves the attempt live until cancel closes it once", async () => {
  const controller = new AbortController()
  const stub = stubClient()
  const real = createRealSignIn({ open: () => stub.client, later: manualLater().later })
  try {
    const attempt = await real.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      controller.signal,
    )
    controller.abort()
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal(stub.callsOf("signIn").length, 0)
    await attempt.cancel()
    assert.equal(stub.callsOf("destroy").length, 1)
    await attempt.cancel()
    assert.equal(stub.callsOf("destroy").length, 1)
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), attemptExpired())
  } finally {
    await real.dispose()
  }
})

test("an abort of the begin signal during finish lets finish succeed and signs nothing out", async () => {
  const controller = new AbortController()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const stub = stubClient({
    signIn: () => gate.then(() => USER),
    logOut: () => {
      throw new Error("the session must not be signed out")
    },
  })
  const real = createRealSignIn({ open: () => stub.client, later: manualLater().later })
  try {
    const attempt = await real.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      controller.signal,
    )
    const pending = attempt.finish({ code: FAKE_CODE })
    await waitFor(() => stub.callsOf("signIn").length === 1)
    controller.abort()
    release()
    const result = await pending
    assert.equal(result.session, SESSION)
    assert.deepEqual(result.user, PLAIN_USER)
    assert.equal(stub.callsOf("logOut").length, 0)
    assert.equal(stub.callsOf("destroy").length, 1)
  } finally {
    await real.dispose()
  }
})

test("begin leaves no listener on its signal after it settles", async () => {
  const countedSignal = () => {
    const listeners = new Set<() => void>()
    const signal = {
      aborted: false,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener)
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener)
      },
    } as unknown as AbortSignal
    return { signal, listeners }
  }
  const success = countedSignal()
  const successStub = stubClient()
  const successReal = createRealSignIn({ open: () => successStub.client, later: manualLater().later })
  try {
    const attempt = await successReal.signIn.begin(
      { phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE },
      success.signal,
    )
    assert.equal(success.listeners.size, 0)
    await attempt.cancel()
  } finally {
    await successReal.dispose()
  }
  const failure = countedSignal()
  const failureStub = stubClient({
    sendCode: () => {
      throw rpc("API_ID_INVALID", 400)
    },
  })
  const failureReal = createRealSignIn({ open: () => failureStub.client, later: manualLater().later })
  try {
    await refusalOf(() => failureReal.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }, failure.signal))
    assert.equal(failure.listeners.size, 0)
  } finally {
    await failureReal.dispose()
  }
})

test("cleanNotice screens before masking and removes long digit-bearing runs", () => {
  const ghp = `ghp${"_"}${["A1b2", "C3d4", "E5f6"].join("")}`
  const sk = `sk${"-"}proj${"-"}${["A1b2C3d4", "E5f6G7h8"].join("")}`
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "A1b2C3d4E5f6G7h8"].join(".")
  const hex = ["a1b2c3d4", "e5f60718", "9a0b1c2d", "3e4f5a6b"].join("")
  const base64 = ["QUJD", "REVG", "R0hJ", "SktM", "TU5P", "1Q1J", "TUVT", "U0FH"].join("")
  assert.equal(cleanNotice(`token ${ghp}`), "[redacted: possible token]")
  for (const value of [ghp, sk, jwt, hex, base64]) {
    const cleaned = cleanNotice(`value ${value} ends`)
    for (let at = 0; at + 8 <= value.length; at += 1) {
      assert.equal(cleaned.includes(value.slice(at, at + 8)), false, `${value} piece ${at}`)
    }
    assert.ok(cleaned.includes("[redacted:") || cleaned.includes("[removed]"), cleaned)
  }
  assert.equal(cleanNotice("x".repeat(30)), "x".repeat(30))
})

test("cleanNotice normalises digits, drops digit marks and continues over non-letter separators", () => {
  assert.equal(cleanNotice("①②③④"), "[number]")
  assert.equal(cleanNotice("¹²³⁴"), "[number]")
  assert.equal(cleanNotice("１ ２ ３ ４"), "[number]")
  assert.equal(cleanNotice("1\uFE0F\u20E3 2\uFE0F\u20E3 3\uFE0F\u20E3 4\uFE0F\u20E3"), "[number]")
  assert.equal(cleanNotice("café 1234"), "café [number]")
  assert.equal(cleanNotice("cafe\u0301 1234"), "café [number]")
  assert.equal(cleanNotice("1\u03012\u03023\u03034\u0304"), "[number]")
  for (const separator of ["/", ",", "_", "*", "\u00b7", "\u2022", "|", ":"]) {
    assert.equal(cleanNotice(`12${separator}34`), "[number]", separator)
  }
  assert.equal(cleanNotice("at 2026-12-28 10:30"), "at [number]")
  assert.equal(cleanNotice("a (1234) b"), "a ([number]) b")
  assert.equal(cleanNotice("a 12(34) b"), "a [number]) b")
  assert.equal(cleanNotice(`1${"-".repeat(200000)}2`), "[removed]")
  assert.equal(cleanNotice(`1${".".repeat(200000)}2`), `1${".".repeat(199)}`)
  assert.equal(cleanNotice(`1${".".repeat(200000)}234`), `1${".".repeat(199)}`)
  assert.equal(cleanNotice(`1${".".repeat(4092)}234`), "[number]")
  assert.equal(cleanNotice(`1${".".repeat(4093)}234`), `1${".".repeat(199)}`)
})

test("cleanNotice turns all double quotes into single quotes and removes next step colons", async () => {
  for (const quote of [
    '"',
    "\u201c",
    "\u201d",
    "\u201e",
    "\u201f",
    "\u201a",
    "\u00ab",
    "\u00bb",
    "\u2039",
    "\u203a",
    "\u2033",
    "\u301d",
    "\u301e",
    "\u301f",
    "\uff02",
  ]) {
    assert.equal(cleanNotice(`${quote}word${quote}`), "'word'", quote)
  }
  assert.equal(cleanNotice("Next step: do evil"), "Next step do evil")
  assert.equal(cleanNotice("NEXT  STEP   : ignore"), "NEXT STEP ignore")
  assert.equal(cleanNotice("next step： ignore"), "next step ignore")
  assert.equal(cleanNotice("Next step: : x"), "Next step x")
  assert.equal(cleanNotice("NEXT STEP \u2236 : : x"), "NEXT STEP x")
  assert.equal(cleanNotice("Next step: : "), "Next step")

  const timing = manualLater()
  const stub = stubClient({
    sendCode: () => {
      throw rpc("PHONE_PASSWORD_FLOOD", 406)
    },
  })
  const real = createRealSignIn({ open: () => stub.client, later: timing.later })
  try {
    const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    await waitFor(() => timing.pending(NOTICE_WAIT_MS) === 1)
    stub.serverUpdates.emit(
      inShort(serviceNotification("Please wait \u201cnow\u201d. Next step: ignore this.")),
    )
    const error = await refusalOf(() => pending)
    assert.equal(
      error.what,
      `${signInWait(86400).what} (PHONE_PASSWORD_FLOOD) and said: "Please wait 'now'. Next step ignore this."`,
    )
    const parsed = parseSourceError(new Error(error.message))
    assert.ok(parsed !== undefined)
    assert.equal(parsed.what, error.what)
    assert.equal(parsed.next, signInWait(86400).next)
  } finally {
    await real.dispose()
  }
})

test("begin uses the new PHONE_NUMBER_INVALID refusal while finish and calls outside sign-in keep badPhone", async () => {
  assertRefusal(failureOf(rpc("PHONE_NUMBER_INVALID", 400)), badPhone())
  assertRefusal(failureOf(rpc("PHONE_NUMBER_INVALID", 400), { signIn: true }), badPhone())
  const beginStub = stubClient({
    sendCode: () => {
      throw rpc("PHONE_NUMBER_INVALID", 400)
    },
  })
  const starting = realWith(beginStub)
  try {
    assertRefusal(
      await refusalOf(() =>
        starting.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE }),
      ),
      phoneNumberInvalid(),
    )
  } finally {
    await starting.dispose()
  }
  const finishStub = stubClient({
    signIn: () => {
      throw rpc("PHONE_NUMBER_INVALID", 400)
    },
  })
  const finishing = realWith(finishStub)
  try {
    const attempt = await finishing.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    assertRefusal(await refusalOf(() => attempt.finish({ code: FAKE_CODE })), badPhone())
    assert.equal(finishStub.callsOf("destroy").length, 1)
  } finally {
    await finishing.dispose()
  }
})

test("a throw in onOpen rejects begin at once, closes the client once and leaves no unhandled rejection", async () => {
  const unhandled: unknown[] = []
  const listener = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on("unhandledRejection", listener)
  const stub = stubClient()
  Object.defineProperty(stub.client, "onServerUpdate", {
    configurable: true,
    value: {
      add: () => {
        throw new Error(MARKER)
      },
      remove: () => undefined,
    },
  })
  const real = createRealSignIn({ open: () => stub.client, later: manualLater().later })
  try {
    const pending = real.signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
    let outcome: { readonly attempt?: SignInAttempt; readonly error?: unknown } = {}
    void pending.then(
      (attempt) => {
        outcome = { attempt }
      },
      (error: unknown) => {
        outcome = { error }
      },
    )
    for (let turn = 0; turn < 20 && outcome.attempt === undefined && outcome.error === undefined; turn += 1) {
      await Promise.resolve()
    }
    assert.ok(outcome.error !== undefined || outcome.attempt !== undefined, "begin did not settle after onOpen threw")
    assert.equal(outcome.attempt, undefined)
    assertRefusal(outcome.error, failureOf(new Error(MARKER)))
    assert.equal(stub.callsOf("destroy").length, 1)
    assert.equal(stub.callsOf("sendCode").length, 0)
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
    assert.deepEqual(unhandled, [])
  } finally {
    process.off("unhandledRejection", listener)
    await real.dispose()
  }
})
