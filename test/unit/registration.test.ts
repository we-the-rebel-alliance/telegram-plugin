import assert from "node:assert/strict"
import { test } from "node:test"
import type { ConnectorTokenResult } from "@we-the-rebel-alliance/plugin-contract/credentials"
import {
  BROKER_BACKGROUND_RETRY_MS,
  BROKER_MAX_LIFE_MS,
  BROKER_RETRY_MS,
  BROKER_WAIT_MS,
  brokerAsk,
  createReloadGate,
  createSharedRegistration,
  parseBrokerRegistration,
  sharedRegistration,
} from "../../src/registration.ts"
import { FAKE_REGISTRATION_ONE, FAKE_REGISTRATION_TWO } from "../support/sign-in.ts"
import { manualTiming, type ManualTiming } from "../support/timing.ts"

const INCOMPLETE =
  "the shared Telegram registration in the environment is incomplete: set both TELEGRAM_API_ID and TELEGRAM_API_HASH, or neither"
const INVALID =
  "the shared Telegram registration in the environment is not valid: TELEGRAM_API_ID must be a number and TELEGRAM_API_HASH 32 hexadecimal characters"
const BROKER_MALFORMED =
  "the shared Telegram registration from the host's connector broker is not valid, so no shared Telegram registration is used"
const HOST_TEXT = "host-text-must-not-leak"
const NOT_A_PAIR = "not a pair"
const OPAQUE = "opaque"

const HASH = "0".repeat(32)
const UPPER_HASH = "F".repeat(32)

function seams(timing: ManualTiming) {
  return {
    now: timing.now,
    later: (fn: () => void, ms: number) => {
      const handle = timing.timing.setTimeout?.(fn, ms)
      return () => {
        timing.timing.clearTimeout?.(handle)
      }
    },
  }
}

function hostToken(registration: typeof FAKE_REGISTRATION_ONE, expiresIn?: number): ConnectorTokenResult {
  return {
    ok: true,
    value: {
      accessToken: JSON.stringify({ id: registration.id, hash: registration.hash }),
      tokenType: "Bearer",
      kind: "telegram",
      source: "host",
      ...(expiresIn === undefined ? {} : { expiresIn }),
      scope: "registration:read",
    },
  }
}

function hostFailure(code: "NEEDS_SIGN_IN" | "PERMISSION_DENIED" | "INPUT_INVALID" | "UNAVAILABLE"): ConnectorTokenResult {
  return { ok: false, code, what: HOST_TEXT, next: HOST_TEXT, message: HOST_TEXT }
}

test("neither environment variable gives no shared registration", () => {
  assert.deepEqual(sharedRegistration({}), {})
  assert.deepEqual(sharedRegistration({ TELEGRAM_API_ID: "", TELEGRAM_API_HASH: "" }), {})
  assert.deepEqual(sharedRegistration({ TELEGRAM_API_ID: "   ", TELEGRAM_API_HASH: "\t" }), {})
})

test("both valid variables give the registration, with an upper-case hash stored lower-case", () => {
  assert.deepEqual(sharedRegistration({ TELEGRAM_API_ID: "1", TELEGRAM_API_HASH: HASH }), {
    registration: { id: 1, hash: HASH },
  })
  assert.deepEqual(sharedRegistration({ TELEGRAM_API_ID: "2", TELEGRAM_API_HASH: UPPER_HASH }), {
    registration: { id: 2, hash: "f".repeat(32) },
  })
})

test("surrounding spaces are trimmed from both variables", () => {
  assert.deepEqual(
    sharedRegistration({ TELEGRAM_API_ID: " 1 ", TELEGRAM_API_HASH: ` ${UPPER_HASH} ` }),
    { registration: { id: 1, hash: "f".repeat(32) } },
  )
})

test("only one variable is the fixed incomplete problem, naming no value", () => {
  for (const env of [
    { TELEGRAM_API_ID: "1" },
    { TELEGRAM_API_HASH: HASH },
    { TELEGRAM_API_ID: "", TELEGRAM_API_HASH: HASH },
    { TELEGRAM_API_ID: "1", TELEGRAM_API_HASH: "  " },
  ] as const) {
    const result = sharedRegistration(env)
    assert.deepEqual(result, { problem: INCOMPLETE })
    assert.equal("registration" in result, false)
    for (const value of Object.values(env)) {
      if (value.trim() !== "") assert.equal(result.problem?.includes(value.trim()), false)
    }
  }
})

test("a malformed id or hash is the fixed invalid problem, naming no value", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["0", HASH],
    ["-1", HASH],
    ["1.5", HASH],
    ["abc", HASH],
    ["1".repeat(13), HASH],
    ["1", "0".repeat(31)],
    ["1", "0".repeat(33)],
    ["1", "g".repeat(32)],
  ]
  for (const [id, hash] of cases) {
    const result = sharedRegistration({ TELEGRAM_API_ID: id, TELEGRAM_API_HASH: hash })
    assert.deepEqual(result, { problem: INVALID }, `${id} ${hash}`)
    assert.equal("registration" in result, false)
    assert.equal(result.problem?.includes(id), false, id)
    assert.equal(result.problem?.includes(hash), false, hash)
  }
})

test("every problem sentence is one of the two fixed sentences", () => {
  const envs = [
    { TELEGRAM_API_ID: "1" },
    { TELEGRAM_API_HASH: HASH },
    { TELEGRAM_API_ID: "0", TELEGRAM_API_HASH: HASH },
    { TELEGRAM_API_ID: "abc", TELEGRAM_API_HASH: HASH },
    { TELEGRAM_API_ID: "1", TELEGRAM_API_HASH: "g".repeat(32) },
  ] as const
  for (const env of envs) {
    const { problem } = sharedRegistration(env)
    assert.ok(problem === INCOMPLETE || problem === INVALID)
  }
})

test("parseBrokerRegistration accepts only the exact compact pair in either key order", () => {
  const one = FAKE_REGISTRATION_ONE
  assert.deepEqual(parseBrokerRegistration(JSON.stringify({ id: one.id, hash: one.hash })), one)
  assert.deepEqual(parseBrokerRegistration(JSON.stringify({ hash: one.hash, id: one.id })), one)
  assert.deepEqual(parseBrokerRegistration(JSON.stringify({ id: 2_147_483_647, hash: one.hash })), {
    id: 2_147_483_647,
    hash: one.hash,
  })
  const compact = JSON.stringify({ id: one.id, hash: one.hash })
  const refused: readonly string[] = [
    JSON.stringify([one]),
    JSON.stringify(null),
    JSON.stringify("hello"),
    JSON.stringify({ id: String(one.id), hash: one.hash }),
    JSON.stringify({ id: 0, hash: one.hash }),
    JSON.stringify({ id: -1, hash: one.hash }),
    JSON.stringify({ id: 1.5, hash: one.hash }),
    JSON.stringify({ id: 2_147_483_648, hash: one.hash }),
    JSON.stringify({ id: Number.MAX_SAFE_INTEGER + 1, hash: one.hash }),
    JSON.stringify({ id: one.id, hash: FAKE_REGISTRATION_TWO.hash.toUpperCase() }),
    JSON.stringify({ id: one.id, hash: one.hash.slice(0, 31) }),
    JSON.stringify({ id: one.id, hash: `${one.hash}0` }),
    JSON.stringify({ id: one.id, hash: one.hash, extra: true }),
    JSON.stringify({ id: one.id }),
    JSON.stringify({ hash: one.hash }),
    `{"id":${one.id},"id":${one.id},"hash":"${one.hash}"}`,
    ` ${compact}`,
    `${compact}\n`,
    `{"id": ${one.id}, "hash": "${one.hash}"}`,
    `{"id":1e3,"hash":"${one.hash}"}`,
    `{"id":1.0,"hash":"${one.hash}"}`,
    `{"id":01,"hash":"${one.hash}"}`,
    OPAQUE,
    "",
  ]
  for (const token of refused) assert.equal(parseBrokerRegistration(token), undefined, token)
})

test("the environment route never asks the broker", async () => {
  let asks = 0
  const source = createSharedRegistration({
    env: { TELEGRAM_API_ID: String(FAKE_REGISTRATION_ONE.id), TELEGRAM_API_HASH: FAKE_REGISTRATION_ONE.hash },
    ask: async () => {
      asks += 1
      return hostToken(FAKE_REGISTRATION_TWO)
    },
  })
  try {
    assert.equal(source.expected(), true)
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "environment" })
    assert.equal(asks, 0)
    assert.deepEqual(source.problems(), [])
  } finally {
    source.dispose()
  }
})

test("a half-set or malformed environment switches the broker route off and reports the environment problem", async () => {
  const cases: ReadonlyArray<readonly [Readonly<Record<string, string>>, string]> = [
    [{ TELEGRAM_API_ID: String(FAKE_REGISTRATION_ONE.id) }, INCOMPLETE],
    [{ TELEGRAM_API_HASH: FAKE_REGISTRATION_ONE.hash }, INCOMPLETE],
    [{ TELEGRAM_API_ID: "abc", TELEGRAM_API_HASH: FAKE_REGISTRATION_ONE.hash }, INVALID],
  ]
  for (const [env, problem] of cases) {
    let asks = 0
    const source = createSharedRegistration({
      env,
      ask: async () => {
        asks += 1
        return hostToken(FAKE_REGISTRATION_TWO)
      },
    })
    try {
      assert.equal(source.expected(), false)
      assert.deepEqual(await source.resolve(), { reason: "absent" })
      assert.equal(asks, 0)
      assert.deepEqual(source.problems(), [problem])
      await Promise.resolve()
      assert.equal(asks, 0)
    } finally {
      source.dispose()
    }
  }
})

test("the broker route holds a good pair for its life, caps the life at ten minutes and asks every time without expiresIn", async () => {
  const timing = manualTiming()
  let asks = 0
  let answer: ConnectorTokenResult = hostToken(FAKE_REGISTRATION_ONE, 60)
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return answer
    },
    ...seams(timing),
  })
  try {
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 1)
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 1)
    timing.tick(60 * 1000)
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 2)
  } finally {
    source.dispose()
  }

  const capTiming = manualTiming()
  let capAsks = 0
  const capAnswer = hostToken(FAKE_REGISTRATION_ONE, 3600)
  const capped = createSharedRegistration({
    env: {},
    ask: async () => {
      capAsks += 1
      return capAnswer
    },
    ...seams(capTiming),
  })
  try {
    assert.deepEqual(await capped.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    capTiming.tick(BROKER_MAX_LIFE_MS - 1)
    assert.deepEqual(await capped.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(capAsks, 1)
    capTiming.tick(1)
    assert.deepEqual(await capped.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(capAsks, 2)
  } finally {
    capped.dispose()
  }

  let noAsks = 0
  const unheld = createSharedRegistration({
    env: {},
    ask: async () => {
      noAsks += 1
      return hostToken(FAKE_REGISTRATION_ONE)
    },
  })
  try {
    assert.deepEqual(await unheld.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.deepEqual(await unheld.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(noAsks, 2)
  } finally {
    unheld.dispose()
  }
})

test("a stored opencode credential is never a shared registration", async () => {
  const timing = manualTiming()
  let asks = 0
  let sourceKind: "opencode" | "host" = "opencode"
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      if (sourceKind === "opencode") {
        return {
          ok: true,
          value: {
            accessToken: JSON.stringify({ id: FAKE_REGISTRATION_ONE.id, hash: FAKE_REGISTRATION_ONE.hash }),
            tokenType: "Bearer",
            kind: "telegram",
            source: "opencode",
            expiresIn: 600,
            scope: "registration:read",
          },
        }
      }
      return hostToken(FAKE_REGISTRATION_ONE, 600)
    },
    ...seams(timing),
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "absent" })
    assert.equal(asks, 1)
    sourceKind = "host"
    assert.deepEqual(await source.resolve(), { reason: "absent" })
    assert.equal(asks, 1)
    timing.tick(BROKER_RETRY_MS)
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 2)
  } finally {
    source.dispose()
  }
})

test("each failure code maps as the broker route requires", async () => {
  const cases: ReadonlyArray<
    readonly ["NEEDS_SIGN_IN" | "PERMISSION_DENIED" | "INPUT_INVALID" | "UNAVAILABLE", "absent" | "unavailable"]
  > = [
    ["NEEDS_SIGN_IN", "absent"],
    ["PERMISSION_DENIED", "absent"],
    ["INPUT_INVALID", "absent"],
    ["UNAVAILABLE", "unavailable"],
  ]
  for (const [code, expected] of cases) {
    let asks = 0
    const source = createSharedRegistration({
      env: {},
      ask: async () => {
        asks += 1
        return hostFailure(code)
      },
    })
    try {
      assert.deepEqual(await source.resolve(), { reason: expected }, code)
      assert.equal(asks, 1, code)
      assert.deepEqual(source.problems(), [], code)
    } finally {
      source.dispose()
    }
  }
})

test("an ask that throws, rejects or answers something else answers unavailable", async () => {
  const throwing = createSharedRegistration({
    env: {},
    ask: (() => {
      throw new Error(HOST_TEXT)
    }) as never,
  })
  try {
    assert.deepEqual(await throwing.resolve(), { reason: "unavailable" })
  } finally {
    throwing.dispose()
  }
  const rejecting = createSharedRegistration({
    env: {},
    ask: async () => {
      throw new Error(HOST_TEXT)
    },
  })
  try {
    assert.deepEqual(await rejecting.resolve(), { reason: "unavailable" })
  } finally {
    rejecting.dispose()
  }
  for (const raw of [null, "token", 4, [], { ok: true }, { ok: false }, { ok: "yes" }]) {
    const source = createSharedRegistration({
      env: {},
      ask: async () => raw as never,
    })
    try {
      assert.deepEqual(await source.resolve(), { reason: "unavailable" }, JSON.stringify(raw))
    } finally {
      source.dispose()
    }
  }
})

test("an ask that never settles answers unavailable after BROKER_WAIT_MS, aborts its signal and leaves only the background retry timer", async () => {
  const timing = manualTiming()
  let asks = 0
  let askedSignal: AbortSignal | undefined
  const source = createSharedRegistration({
    env: {},
    ask: (signal) => {
      asks += 1
      askedSignal = signal
      return new Promise<ConnectorTokenResult>(() => undefined)
    },
    ...seams(timing),
  })
  try {
    const pending = source.resolve()
    await Promise.resolve()
    assert.equal(asks, 1)
    assert.equal(timing.pending(), 1)
    timing.tick(BROKER_WAIT_MS)
    assert.deepEqual(await pending, { reason: "unavailable" })
    assert.equal(askedSignal?.aborted, true)
    assert.equal(timing.pending(), 1)
  } finally {
    source.dispose()
  }
})

test("concurrent resolves share one ask", async () => {
  let asks = 0
  let release: ((result: ConnectorTokenResult) => void) | undefined
  const source = createSharedRegistration({
    env: {},
    ask: () => {
      asks += 1
      return new Promise<ConnectorTokenResult>((resolve) => {
        release = resolve
      })
    },
  })
  try {
    const first = source.resolve()
    const second = source.resolve()
    assert.equal(asks, 1)
    const answer = release
    assert.ok(answer !== undefined)
    answer(hostToken(FAKE_REGISTRATION_ONE))
    assert.deepEqual(await first, { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.deepEqual(await second, { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 1)
  } finally {
    source.dispose()
  }
})

test("a caller abort stops only its wait and the shared ask goes on for the others", async () => {
  let asks = 0
  let askedSignal: AbortSignal | undefined
  let release: ((result: ConnectorTokenResult) => void) | undefined
  const source = createSharedRegistration({
    env: {},
    ask: (signal) => {
      asks += 1
      askedSignal = signal
      return new Promise<ConnectorTokenResult>((resolve) => {
        release = resolve
      })
    },
  })
  try {
    const controller = new AbortController()
    const first = source.resolve(controller.signal)
    const second = source.resolve()
    assert.equal(asks, 1)
    controller.abort()
    assert.deepEqual(await first, { reason: "unavailable" })
    assert.equal(askedSignal?.aborted, false)
    const answer = release
    assert.ok(answer !== undefined)
    answer(hostToken(FAKE_REGISTRATION_ONE))
    assert.deepEqual(await second, { registration: FAKE_REGISTRATION_ONE, route: "broker" })
  } finally {
    source.dispose()
  }
})

test("the last caller aborting aborts the ask signal, leaves no timer and does not remember a failure", async () => {
  const timing = manualTiming()
  const signals: AbortSignal[] = []
  let asks = 0
  let releaseSecond: ((result: ConnectorTokenResult) => void) | undefined
  const source = createSharedRegistration({
    env: {},
    ask: (signal) => {
      asks += 1
      signals.push(signal)
      if (asks === 1) return new Promise<ConnectorTokenResult>(() => undefined)
      return new Promise<ConnectorTokenResult>((resolve) => {
        releaseSecond = resolve
      })
    },
    ...seams(timing),
  })
  try {
    const controller = new AbortController()
    const pending = source.resolve(controller.signal)
    assert.equal(asks, 1)
    assert.equal(timing.pending(), 1)
    controller.abort()
    assert.deepEqual(await pending, { reason: "unavailable" })
    assert.equal(signals[0]?.aborted, true)
    assert.equal(timing.pending(), 0)
    const second = source.resolve()
    assert.equal(asks, 2)
    const release = releaseSecond
    assert.ok(release !== undefined)
    release(hostToken(FAKE_REGISTRATION_ONE))
    assert.deepEqual(await second, { registration: FAKE_REGISTRATION_ONE, route: "broker" })
  } finally {
    source.dispose()
  }
})

test("a failed ask is remembered for ten seconds and an outside resolve then asks again", async () => {
  const timing = manualTiming()
  let nowValue = 0
  let asks = 0
  let answer: ConnectorTokenResult = hostFailure("UNAVAILABLE")
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return answer
    },
    now: () => nowValue,
    later: seams(timing).later,
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.equal(asks, 1)
    nowValue = BROKER_RETRY_MS - 1
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.equal(asks, 1)
    assert.equal(timing.pending(), 1)
    answer = hostToken(FAKE_REGISTRATION_ONE)
    nowValue = BROKER_RETRY_MS
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 2)
    assert.equal(timing.pending(), 0)
  } finally {
    source.dispose()
  }
})

test("a background retry clears the remembered failure when the timer fires before the memory ends", async () => {
  const timing = manualTiming()
  let nowValue = 0
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return hostFailure("UNAVAILABLE")
    },
    now: () => nowValue,
    later: seams(timing).later,
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.equal(asks, 1)
    assert.equal(timing.pending(), 1)
    nowValue = BROKER_RETRY_MS - 1
    timing.tick(BROKER_BACKGROUND_RETRY_MS[0])
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(asks, 2)
    assert.equal(timing.pending(), 1)
    timing.tick(29_999)
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    assert.equal(asks, 2)
    timing.tick(1)
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    assert.equal(asks, 3)
  } finally {
    source.dispose()
  }
})

test("outside resolve failures leave a pending retry timer and its delay alone", async () => {
  const timing = manualTiming()
  let nowValue = 0
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return hostFailure("UNAVAILABLE")
    },
    now: () => nowValue,
    later: seams(timing).later,
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.equal(asks, 1)
    assert.equal(timing.pending(), 1)
    for (let index = 0; index < 3; index += 1) {
      nowValue += BROKER_RETRY_MS + 1
      assert.deepEqual(await source.resolve(), { reason: "unavailable" })
      assert.equal(asks, index + 2)
      assert.equal(timing.pending(), 1)
    }
    timing.tick(BROKER_BACKGROUND_RETRY_MS[0])
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(asks, 5)
    assert.equal(timing.pending(), 1)
    timing.tick(29_999)
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    assert.equal(asks, 5)
    timing.tick(1)
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    assert.equal(asks, 6)
  } finally {
    source.dispose()
  }
})

test("a malformed broker answer is the one fixed problem until a later answer clears it", async () => {
  const timing = manualTiming()
  let answer: ConnectorTokenResult = {
    ok: true,
    value: {
      accessToken: String(NOT_A_PAIR),
      tokenType: "Bearer",
      kind: "telegram",
      source: "host",
      expiresIn: 600,
      scope: "registration:read",
    },
  }
  const source = createSharedRegistration({
    env: {},
    ask: async () => answer,
    ...seams(timing),
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "malformed" })
    assert.deepEqual(source.problems(), [BROKER_MALFORMED])
    answer = hostFailure("NEEDS_SIGN_IN")
    timing.tick(BROKER_RETRY_MS)
    assert.deepEqual(await source.resolve(), { reason: "absent" })
    assert.deepEqual(source.problems(), [])
    answer = hostFailure("UNAVAILABLE")
    timing.tick(BROKER_RETRY_MS)
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.deepEqual(source.problems(), [])
    answer = hostToken(FAKE_REGISTRATION_ONE, 600)
    timing.tick(BROKER_RETRY_MS)
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.deepEqual(source.problems(), [])
  } finally {
    source.dispose()
  }
})

test("expected starts one background ask, follows the last answer and calls changed once per change", async () => {
  const timing = manualTiming()
  let changedCalls = 0
  let asks = 0
  let answer: ConnectorTokenResult = hostToken(FAKE_REGISTRATION_ONE, 1)
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return answer
    },
    changed: () => {
      changedCalls += 1
    },
    ...seams(timing),
  })
  try {
    assert.equal(source.expected(), false)
    assert.equal(asks, 1)
    assert.equal(source.expected(), false)
    assert.equal(asks, 1)
    for (let turn = 0; turn < 20 && changedCalls === 0; turn += 1) await Promise.resolve()
    assert.equal(source.expected(), true)
    assert.equal(changedCalls, 1)
    assert.equal(asks, 1)
    timing.tick(1000)
    answer = hostFailure("UNAVAILABLE")
    assert.equal(source.expected(), true)
    assert.equal(changedCalls, 1)
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.equal(source.expected(), false)
    assert.equal(changedCalls, 2)
  } finally {
    source.dispose()
  }
})

test("a failed ask retries in the background at ten seconds and a good answer makes expected true and changed fires once", async () => {
  const timing = manualTiming()
  let asks = 0
  let changedCalls = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return asks === 1 ? hostFailure("NEEDS_SIGN_IN") : hostToken(FAKE_REGISTRATION_ONE, 600)
    },
    changed: () => {
      changedCalls += 1
    },
    ...seams(timing),
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "absent" })
    assert.equal(source.expected(), false)
    assert.equal(changedCalls, 0)
    assert.equal(asks, 1)
    timing.tick(BROKER_BACKGROUND_RETRY_MS[0])
    for (let turn = 0; turn < 20 && changedCalls === 0; turn += 1) await Promise.resolve()
    assert.equal(asks, 2)
    assert.equal(source.expected(), true)
    assert.equal(changedCalls, 1)
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    assert.equal(asks, 2)
  } finally {
    source.dispose()
  }
})

test("background retries run at 10, 30, 60, 120 and 300 seconds and then stop", async () => {
  const timing = manualTiming()
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return hostFailure("UNAVAILABLE")
    },
    ...seams(timing),
  })
  try {
    assert.deepEqual(BROKER_BACKGROUND_RETRY_MS, [10_000, 30_000, 60_000, 120_000, 300_000])
    assert.deepEqual(await source.resolve(), { reason: "unavailable" })
    assert.equal(asks, 1)
    assert.equal(timing.pending(), 1)
    for (let index = 0; index < BROKER_BACKGROUND_RETRY_MS.length; index += 1) {
      const delay = BROKER_BACKGROUND_RETRY_MS[index]
      assert.ok(delay !== undefined)
      timing.tick(delay)
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
      assert.equal(asks, index + 2)
      assert.equal(timing.pending(), index + 1 < BROKER_BACKGROUND_RETRY_MS.length ? 1 : 0)
    }
    timing.tick(1_000_000)
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    assert.equal(asks, 6)
    assert.equal(timing.pending(), 0)
  } finally {
    source.dispose()
  }
})

test("dispose cancels a pending background retry", async () => {
  const timing = manualTiming()
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return hostFailure("NEEDS_SIGN_IN")
    },
    ...seams(timing),
  })
  try {
    assert.deepEqual(await source.resolve(), { reason: "absent" })
    assert.equal(timing.pending(), 1)
    source.dispose()
    assert.equal(timing.pending(), 0)
    timing.tick(1_000_000)
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    assert.equal(asks, 1)
  } finally {
    source.dispose()
  }
})

test("after dispose resolve answers unavailable without asking and expected starts nothing", async () => {
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return hostToken(FAKE_REGISTRATION_ONE)
    },
  })
  source.dispose()
  assert.equal(source.expected(), false)
  await Promise.resolve()
  assert.equal(asks, 0)
  assert.deepEqual(await source.resolve(), { reason: "unavailable" })
  assert.equal(asks, 0)
})

test("createReloadGate holds changes before ready, flushes once, reloads after ready and stops after close", () => {
  let reloads = 0
  const gate = createReloadGate(() => {
    reloads += 1
  })
  gate.changed()
  gate.changed()
  assert.equal(reloads, 0)
  gate.ready()
  assert.equal(reloads, 1)
  gate.changed()
  assert.equal(reloads, 2)
  gate.changed()
  assert.equal(reloads, 3)
  gate.close()
  gate.changed()
  gate.ready()
  gate.changed()
  assert.equal(reloads, 3)
})

test("errors from a reload through the gate are swallowed", async () => {
  for (const reload of [
    () => {
      throw new Error(HOST_TEXT)
    },
    async () => {
      throw new Error(HOST_TEXT)
    },
  ]) {
    const gate = createReloadGate(reload)
    gate.changed()
    gate.ready()
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    gate.changed()
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    gate.close()
  }
})

test("errors from changed are swallowed", async () => {
  for (const changed of [
    () => {
      throw new Error(HOST_TEXT)
    },
    async () => {
      throw new Error(HOST_TEXT)
    },
  ]) {
    const source = createSharedRegistration({
      env: {},
      ask: async () => hostToken(FAKE_REGISTRATION_ONE),
      changed,
    })
    try {
      assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    } finally {
      source.dispose()
    }
  }
})

test("no reason answer, problem or thrown value carries the registration, its parts or broker text", async () => {
  const hostMessage = "host-secret-text-must-not-leak"
  const failure = {
    ok: false as const,
    code: "UNAVAILABLE" as const,
    what: hostMessage,
    next: hostMessage,
    message: hostMessage,
  }
  const malformed = {
    ok: true as const,
    value: {
      accessToken: String(OPAQUE),
      tokenType: "Bearer" as const,
      kind: "telegram",
      source: "host" as const,
    },
  }
  const sources = [
    createSharedRegistration({ env: {}, ask: async () => failure }),
    createSharedRegistration({ env: {}, ask: async () => malformed }),
    createSharedRegistration({
      env: {},
      ask: async () => {
        throw new Error(`${hostMessage} ${FAKE_REGISTRATION_ONE.id} ${FAKE_REGISTRATION_ONE.hash}`)
      },
    }),
  ]
  try {
    const answers: unknown[] = []
    for (const source of sources) {
      answers.push(await source.resolve())
      answers.push(source.problems())
    }
    const text = JSON.stringify(answers)
    for (const needle of [FAKE_REGISTRATION_ONE.hash, String(FAKE_REGISTRATION_ONE.id), hostMessage]) {
      assert.equal(text.includes(needle), false, `carried ${needle}`)
    }
  } finally {
    for (const source of sources) source.dispose()
  }
})

test("brokerAsk reads the host bridge with scope registration:read and answers a good pair", async () => {
  const symbol = Symbol.for("opencode.plugin.connectorToken")
  const holder = globalThis as unknown as Record<symbol, unknown>
  const timing = manualTiming()
  const calls: Array<{ readonly kind: string; readonly input: unknown }> = []
  holder[symbol] = async (kind: string, input: unknown) => {
    calls.push({ kind, input })
    return JSON.stringify({ id: FAKE_REGISTRATION_ONE.id, hash: FAKE_REGISTRATION_ONE.hash })
  }
  try {
    const source = createSharedRegistration({ env: {}, ask: brokerAsk({}, {}) })
    try {
      assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    } finally {
      source.dispose()
    }
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.kind, "telegram")
    assert.equal((calls[0]?.input as { readonly scope?: unknown } | undefined)?.scope, "registration:read")
    holder[symbol] = async () => OPAQUE
    const malformed = createSharedRegistration({ env: {}, ask: brokerAsk({}, {}) })
    try {
      assert.deepEqual(await malformed.resolve(), { reason: "malformed" })
    } finally {
      malformed.dispose()
    }
    let objectCalls = 0
    holder[symbol] = async () => {
      objectCalls += 1
      return {
        accessToken: JSON.stringify({ id: FAKE_REGISTRATION_ONE.id, hash: FAKE_REGISTRATION_ONE.hash }),
        tokenType: "registration",
        expiresIn: 600,
        scope: "registration:read",
      }
    }
    const held = createSharedRegistration({ env: {}, ask: brokerAsk({}, {}), ...seams(timing) })
    try {
      assert.deepEqual(await held.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
      assert.deepEqual(await held.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
      assert.equal(objectCalls, 1)
    } finally {
      held.dispose()
    }
  } finally {
    delete holder[symbol]
  }
})

test("with no bridge and an empty environment the broker route is absent and fetches nothing", async () => {
  const symbol = Symbol.for("opencode.plugin.connectorToken")
  const holder = globalThis as unknown as Record<symbol, unknown>
  delete holder[symbol]
  const originalFetch = globalThis.fetch
  let fetched = 0
  globalThis.fetch = (async () => {
    fetched += 1
    throw new Error("fetch must not be called")
  }) as typeof fetch
  try {
    const source = createSharedRegistration({ env: {}, ask: brokerAsk({}, {}) })
    try {
      assert.deepEqual(await source.resolve(), { reason: "absent" })
      assert.equal(fetched, 0)
      assert.equal(source.expected(), false)
    } finally {
      source.dispose()
    }
  } finally {
    globalThis.fetch = originalFetch
    delete holder[symbol]
  }
})

test("sessionID is forwarded to connectorToken and isolates cached broker registrations per session", async () => {
  const symbol = Symbol.for("opencode.plugin.connectorToken")
  const holder = globalThis as unknown as Record<symbol, unknown>
  const seen: Array<string | undefined> = []
  holder[symbol] = async (_kind: string, opts?: Record<string, unknown>) => {
    const sid = typeof opts?.["sessionID"] === "string" ? opts["sessionID"] : undefined
    seen.push(sid)
    if (sid === "ses_denied") {
      return { ok: false, code: "PERMISSION_DENIED", what: "denied", next: "ask owner" }
    }
    return {
      accessToken: JSON.stringify({ id: FAKE_REGISTRATION_ONE.id, hash: FAKE_REGISTRATION_ONE.hash }),
      tokenType: "registration",
      expiresIn: 600,
      scope: "registration:read",
    }
  }
  try {
    const source = createSharedRegistration({ env: {}, ask: brokerAsk({}, {}) })
    try {
      assert.deepEqual(await source.resolve(undefined, "ses_ok"), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
      assert.deepEqual(await source.resolve(undefined, "ses_ok"), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
      assert.deepEqual(await source.resolve(undefined, "ses_denied"), { reason: "absent" })
      assert.deepEqual(seen, ["ses_ok", "ses_denied"])
    } finally {
      source.dispose()
    }
  } finally {
    delete holder[symbol]
  }
})
