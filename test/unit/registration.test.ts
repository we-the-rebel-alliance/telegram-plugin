import assert from "node:assert/strict"
import { test } from "node:test"
import { sharedRegistration } from "../../src/registration.ts"

const INCOMPLETE =
  "the shared Telegram registration in the environment is incomplete: set both TELEGRAM_API_ID and TELEGRAM_API_HASH, or neither"
const INVALID =
  "the shared Telegram registration in the environment is not valid: TELEGRAM_API_ID must be a number and TELEGRAM_API_HASH 32 hexadecimal characters"

const HASH = "0".repeat(32)
const UPPER_HASH = "F".repeat(32)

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
