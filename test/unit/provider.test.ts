import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { createTelegram } from "../../src/provider/telegram.ts"

const telegram = createTelegram()

/** Run one read and return the refusal it throws. */
async function refusalFor(alias: string, signal?: AbortSignal): Promise<SourceError> {
  try {
    await telegram.user(alias, signal)
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail(`the Telegram port answered for ${alias}`)
}

test("the real port refuses every alias with NEEDS_SIGN_IN in the contract form", async () => {
  for (const alias of ["default", "work", "personal"]) {
    const error = await refusalFor(alias)
    assert.equal(error.code, "NEEDS_SIGN_IN", alias)
    assert.match(error.message, /^NEEDS_SIGN_IN: .+\. Next step: .+\.$/, alias)
  }
})

test("the next step names the alias's own integration and gives one true instruction", async () => {
  const cases = [
    ["default", "telegram"],
    ["work", "telegram-work"],
    ["personal", "telegram-personal"],
  ] as const
  for (const [alias, integration] of cases) {
    const error = await refusalFor(alias)
    const next = `Wait for a version of this plugin that offers sign-in, then sign in to ${integration} from OpenCode's sign-in screen.`
    assert.equal(error.next, next, alias)
    assert.ok(error.message.includes(integration), `${alias}: ${error.message}`)
    assert.ok(error.message.includes(`Next step: ${next}`), `${alias}: ${error.message}`)
  }
  const work = await refusalFor("work")
  assert.doesNotMatch(work.next, /telegram-personal/)
})

test("every port method refuses with NEEDS_SIGN_IN in the contract form", async () => {
  const calls: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
    ["user", () => telegram.user("work")],
    ["chats", () => telegram.chats("work", { limit: 1 })],
    ["chat", () => telegram.chat("work", { id: "1" })],
    ["history", () => telegram.history("work", { chat: "1", limit: 1 })],
    ["newer", () => telegram.newer("work", { chat: "1", limit: 1 })],
    ["message", () => telegram.message("work", { chat: "1", id: 1 })],
    ["download", () => telegram.download("work", { chat: "1", id: 1, index: 0, maxBytes: 1024 })],
    ["search", () => telegram.search("work", { query: "code", limit: 1 })],
    ["thread", () => telegram.thread("work", { chat: "1", rootId: 1, limit: 1 })],
    ["mentions", () => telegram.mentions("work", { since: 0, limit: 1 })],
    ["folders", () => telegram.folders("work")],
    ["folderChats", () => telegram.folderChats("work", { folder: 1 })],
    ["watch", () => telegram.watch("work", () => undefined)],
    ["send", () => telegram.send("work", { chat: "1", text: "Hello" })],
    ["sendFiles", () => telegram.sendFiles("work", { chat: "1", caption: "Hello", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] })],
    ["edit", () => telegram.edit("work", { chat: "1", id: 1, text: "Hello" })],
    ["remove", () => telegram.remove("work", { chat: "1", id: 1 })],
    ["markRead", () => telegram.markRead("work", { chat: "1", maxId: 1 })],
    ["saveDraft", () => telegram.saveDraft("work", { chat: "1", text: "Hello" })],
    ["react", () => telegram.react("work", { chat: "1", id: 1, emoji: "👍" })],
    ["schedule", () => telegram.schedule("work", { chat: "1", text: "Hello", sendAt: 1_800_000_000 })],
    ["scheduled", () => telegram.scheduled("work", { chat: "1" })],
    ["cancelScheduled", () => telegram.cancelScheduled("work", { chat: "1", id: 1 })],
    ["createPoll", () => telegram.createPoll("work", { chat: "1", question: "Which day?", options: ["A", "B"], multiple: false, anonymous: true })],
    ["poll", () => telegram.poll("work", { chat: "1", id: 1 })],
    ["invite", () => telegram.invite("work", { chat: "1", user: "2" })],
  ]
  for (const [name, call] of calls) {
    try {
      await call()
      assert.fail(`${name} answered`)
    } catch (error) {
      assert.ok(error instanceof SourceError, name)
      assert.equal(error.code, "NEEDS_SIGN_IN", name)
      assert.match(error.message, /^NEEDS_SIGN_IN: .+\. Next step: .+\.$/, name)
      assert.ok(error.message.includes("telegram-work"), name)
    }
  }
})
