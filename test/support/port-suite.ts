/** The port tests that need no network, shared by the fake and the real adapter. */
import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { TelegramPort } from "../../src/provider/port.ts"
import type { TelegramSignIn, TelegramRegistration } from "../../src/provider/sign-in.ts"
import { attemptExpired, badPhone } from "../../src/provider/telegram.ts"

const REGISTRATION: TelegramRegistration = { id: 1, hash: "0".repeat(32) }
const PHONE = "+9996610001"
const CODE = "00000"

/** What one port suite run needs from the port and sign-in under test. */
export interface PortSuiteResources {
  readonly port: TelegramPort
  readonly signIn: TelegramSignIn
  readonly dispose?: () => Promise<void>
}

/** Register the signed-out port refusal tests that need no network under the given name. */
export function portRefusalSuite(name: string, make: () => PortSuiteResources): void {
  test(`${name}: every port member refuses with NEEDS_SIGN_IN without a session`, async () => {
    const made = make()
    try {
      const port = made.port
      const calls: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
        ["user", () => port.user("work")],
        ["chats", () => port.chats("work", { limit: 1 })],
        ["chat", () => port.chat("work", { id: "1" })],
        ["history", () => port.history("work", { chat: "1", limit: 1 })],
        ["newer", () => port.newer("work", { chat: "1", limit: 1 })],
        ["message", () => port.message("work", { chat: "1", id: 1 })],
        ["download", () => port.download("work", { chat: "1", id: 1, index: 0, maxBytes: 1024 })],
        ["search", () => port.search("work", { query: "code", limit: 1 })],
        ["thread", () => port.thread("work", { chat: "1", rootId: 1, limit: 1 })],
        ["mentions", () => port.mentions("work", { since: 0, limit: 1 })],
        ["folders", () => port.folders("work")],
        ["folderChats", () => port.folderChats("work", { folder: 1 })],
        ["watch", () => port.watch("work", () => undefined)],
        ["send", () => port.send("work", { chat: "1", text: "Hello" })],
        ["sendFiles", () => port.sendFiles("work", { chat: "1", caption: "Hello", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] })],
        ["edit", () => port.edit("work", { chat: "1", id: 1, text: "Hello" })],
        ["remove", () => port.remove("work", { chat: "1", id: 1 })],
        ["markRead", () => port.markRead("work", { chat: "1", maxId: 1 })],
        ["saveDraft", () => port.saveDraft("work", { chat: "1", text: "Hello" })],
        ["react", () => port.react("work", { chat: "1", id: 1, emoji: "👍" })],
        ["schedule", () => port.schedule("work", { chat: "1", text: "Hello", sendAt: 1_800_000_000 })],
        ["scheduled", () => port.scheduled("work", { chat: "1" })],
        ["cancelScheduled", () => port.cancelScheduled("work", { chat: "1", id: 1 })],
        ["createPoll", () => port.createPoll("work", { chat: "1", question: "Which day?", options: ["A", "B"], multiple: false, anonymous: true })],
        ["poll", () => port.poll("work", { chat: "1", id: 1 })],
        ["invite", () => port.invite("work", { chat: "1", user: "2" })],
      ]
      assert.equal(calls.length, 26)
      for (const [method, call] of calls) {
        try {
          await call()
          assert.fail(`${method} answered`)
        } catch (error) {
          assert.ok(error instanceof SourceError, method)
          assert.equal(error.code, "NEEDS_SIGN_IN", method)
          assert.match(error.message, /^NEEDS_SIGN_IN: .+\. Next step: .+\.$/, method)
          assert.ok(error.message.includes("telegram-work"), method)
        }
      }
    } finally {
      await made.dispose?.()
    }
  })
}

/** Register the sign-in input validation tests that need no network under the given name. */
export function signInInputSuite(name: string, make: () => PortSuiteResources): void {
  test(`${name}: begin refuses a phone that is not a phone number without echoing it`, async () => {
    const made = make()
    try {
      const badPhones: readonly unknown[] = ["", "hello", "+12", "1".repeat(30), 1234567890, undefined]
      for (const phone of badPhones) {
        const expected = badPhone()
        let caught: unknown
        try {
          await made.signIn.begin({ phone: phone as string, registration: REGISTRATION })
        } catch (error) {
          caught = error
        }
        assert.ok(caught instanceof SourceError, `expected a refusal for ${String(phone)}`)
        assert.equal(caught.code, expected.code)
        assert.equal(caught.what, expected.what)
        assert.equal(caught.next, expected.next)
        assert.equal(caught.message, expected.message)
        if (typeof phone === "string" && phone !== "") assert.equal(caught.message.includes(phone), false)
        if (typeof phone === "number") assert.equal(caught.message.includes(String(phone)), false)
      }
    } finally {
      await made.dispose?.()
    }
  })

  test(`${name}: begin refuses a malformed registration`, async () => {
    const made = make()
    try {
      const malformed: readonly unknown[] = [
        { id: 0, hash: "0".repeat(32) },
        { id: -1, hash: "0".repeat(32) },
        { id: 1.5, hash: "0".repeat(32) },
        { id: 1, hash: "0".repeat(31) },
        { id: 1, hash: "g".repeat(32) },
      ]
      for (const registration of malformed) {
        let caught: unknown
        try {
          await made.signIn.begin({ phone: "+9996610001", registration: registration as TelegramRegistration })
        } catch (error) {
          caught = error
        }
        assert.ok(caught instanceof SourceError, "expected a refusal")
        assert.equal(caught.code, "INPUT_INVALID")
        assert.match(caught.message, /^INPUT_INVALID: .+\. Next step: .+\.$/)
      }
    } finally {
      await made.dispose?.()
    }
  })

  test(`${name}: signOut with an empty session answers or refuses with a SourceError only`, async () => {
    const made = make()
    try {
      try {
        await made.signIn.signOut({ session: "", registration: REGISTRATION })
      } catch (error) {
        assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
      }
    } finally {
      await made.dispose?.()
    }
  })

  test(`${name}: cancel refuses a later finish and a finish that was already pending`, async () => {
    const made = make()
    try {
      const expected = attemptExpired()
      const first = await made.signIn.begin({ phone: PHONE, registration: REGISTRATION })
      await first.cancel()
      await first.cancel()
      let later: unknown
      try {
        await first.finish({ code: CODE })
      } catch (error) {
        later = error
      }
      assert.ok(later instanceof SourceError, `expected the attempt-expired refusal, got ${String(later)}`)
      assert.equal(later.code, expected.code)
      assert.equal(later.what, expected.what)
      assert.equal(later.next, expected.next)

      const second = await made.signIn.begin({ phone: PHONE, registration: REGISTRATION })
      const pending = second.finish({ code: CODE })
      await second.cancel()
      let settled: unknown
      try {
        await pending
        assert.fail("a cancelled finish answered")
      } catch (error) {
        settled = error
      }
      assert.ok(settled instanceof SourceError, `expected the attempt-expired refusal, got ${String(settled)}`)
      assert.equal(settled.code, expected.code)
      assert.equal(settled.what, expected.what)
      assert.equal(settled.next, expected.next)
    } finally {
      await made.dispose?.()
    }
  })
}

/** Register the port tests that need no network under the given name. */
export function portSuite(name: string, make: () => PortSuiteResources): void {
  portRefusalSuite(name, make)
  signInInputSuite(name, make)
}
