import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { LibraryClient } from "../../src/provider/client.ts"
import { connectionFailure, failureOf } from "../../src/provider/failures.ts"
import { CANCEL_GRACE_MS, createRealSignIn, type RealSignInOptions } from "../../src/provider/sign-in-real.ts"
import type { TelegramUser } from "../../src/provider/port.ts"
import type { CodeDelivery, TelegramRegistration } from "../../src/provider/sign-in.ts"
import {
  attemptExpired,
  badPhone,
  badRegistration,
  codeExpired,
  needsSignIn,
  passwordNeeded,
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
}

function stubClient(overrides: Partial<Record<OverrideName, Handler>> = {}): Stub {
  const calls: Array<{ readonly method: StubMethod; readonly args: readonly unknown[] }> = []
  let destroyed = false
  let updatesRunning = false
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
  }
}

function rpc(name: string, code = 400, extra: Readonly<Record<string, unknown>> = {}): Error {
  return Object.assign(new Error(MARKER), { code, text: name, ...extra })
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

  const failures: ReadonlyArray<readonly [Error, SourceError, "own" | "shared"]> = [
    [rpc("PHONE_NUMBER_INVALID"), badPhone(), "own"],
    [rpc("FLOOD_WAIT_%d", 420, { seconds: 30 }), signInWait(30), "own"],
    [rpc("API_ID_INVALID"), badRegistration("own"), "own"],
    [rpc("API_ID_INVALID"), badRegistration("shared"), "shared"],
    [rpc("PHONE_NUMBER_FLOOD"), signInWait(86400), "own"],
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
      badPhone(),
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
