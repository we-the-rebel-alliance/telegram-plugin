/**
 * The send action through the real `register`: the preview mints a planId, the commit takes only `{ planId }`, and the
 * permission gate, plan store and account profile rules are the contract's own. The provider is the fake Telegram port
 * behind `handlersFor(runtimeFor(...))`, because `src/index.ts` builds its own provider.
 */
import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { mustWait } from "../../src/provider/telegram.ts"
import { edits, fakeTelegram, removals, sends } from "../support/fake.ts"
import { runtimeFor } from "../support/handlers.ts"
import { registered } from "../support/register.ts"

const WORK_GROUP = "-1000000700000001"
const WORK_SAVED = "1000002"
const TEXT = "A message from the register."
const PLAN_TTL_MS = 15 * 60 * 1000

type Answer = Record<string, unknown>

function answerOf(value: unknown): Answer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Answer
}

async function rpcRefusal(action: () => Promise<unknown>): Promise<{ readonly message: string; readonly data?: Record<string, unknown> }> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`)
    const held = error as Error & { readonly data?: Record<string, unknown> }
    return { message: held.message, ...(held.data === undefined ? {} : { data: held.data }) }
  }
  assert.fail("expected a refusal")
}

test("plan_send answers a planId and commit_send, and commit_send takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_send")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(sends(fake).length, 0, "the preview sends nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_send", { planId, to: "2100101" }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_send", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(sends(fake).length, 0, "a commit with another key sends nothing")
    const committed = answerOf(await plugin.call("commit_send", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(sends(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit at all and ask-changes and sends after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_send", { planId: String(preview["planId"]) }))
      assert.equal(committed["chat_id"], WORK_GROUP, access)
      assert.equal(sends(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_send")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_send",
            resources: ["work:account.read", "work:messages.send"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_send" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit at all or ask-changes, nothing is sent and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
      await assert.rejects(() => plugin.call("commit_send", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(sends(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit is refused and nothing is sent", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    await assert.rejects(() => plugin.call("commit_send", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown plan id is PLAN_INVALID and sends nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_send", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed plan replays its first answer without sending again, and a failed plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_send", { planId }))
    const second = answerOf(await plugin.call("commit_send", { planId }))
    assert.deepEqual(second, first, "a completed plan answers its first result")
    assert.equal(sends(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ sendFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(await failedPlugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_send", { planId }), /RATE_LIMITED:/)
    assert.equal(sends(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_send", { planId }), /PLAN_USED:/)
    assert.equal(sends(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("a plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing sent", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_send", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("a commit_send over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    const second = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_send", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_send", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: send a message", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("plan_reply answers a planId and commit_reply, and commit_reply takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_reply")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(sends(fake).length, 0, "the preview sends nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_reply", { planId, message: 1 }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_reply", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(sends(fake).length, 0, "a commit with another key sends nothing")
    const committed = answerOf(await plugin.call("commit_reply", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(committed["reply_to"], 2)
    assert.equal(sends(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_reply at all and ask-changes and sends after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_reply", { planId: String(preview["planId"]) }))
      assert.equal(committed["reply_to"], 2, access)
      assert.equal(sends(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_reply")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_reply",
            resources: ["work:account.read", "work:messages.send"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_reply" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_reply at all or ask-changes, nothing is sent and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
      await assert.rejects(() => plugin.call("commit_reply", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(sends(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_reply is refused and nothing is sent", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    await assert.rejects(() => plugin.call("commit_reply", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown reply plan id is PLAN_INVALID and sends nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_reply", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed reply plan replays its first answer without sending again, and a failed reply plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_reply", { planId }))
    const second = answerOf(await plugin.call("commit_reply", { planId }))
    assert.deepEqual(second, first, "a completed reply plan answers its first result")
    assert.equal(sends(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ sendFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(await failedPlugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_reply", { planId }), /RATE_LIMITED:/)
    assert.equal(sends(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_reply", { planId }), /PLAN_USED:/)
    assert.equal(sends(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("a reply plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing sent", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_reply", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("a plan_send id given to commit_reply and a plan_reply id given to commit_send are refused by the register", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const sendPreview = answerOf(await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT }))
    await assert.rejects(
      () => plugin.call("commit_reply", { planId: String(sendPreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    assert.equal(sends(fake).length, 0)
    const replyPreview = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    await assert.rejects(
      () => plugin.call("commit_send", { planId: String(replyPreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a commit_reply over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    const second = answerOf(await plugin.call("plan_reply", { account: "work", chat: WORK_GROUP, message: 2, text: TEXT }))
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_reply", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_reply", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: reply to a message", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("plan_edit answers a planId and commit_edit, and commit_edit takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_edit")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(edits(fake).length, 0, "the preview edits nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_edit", { planId, message: 1 }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_edit", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(edits(fake).length, 0, "a commit with another key edits nothing")
    const committed = answerOf(await plugin.call("commit_edit", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_SAVED)
    assert.equal(committed["message_id"], 1)
    assert.equal(edits(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_edit at all and ask-changes and edits after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_edit", { planId: String(preview["planId"]) }))
      assert.equal(committed["message_id"], 1, access)
      assert.equal(edits(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_edit")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_edit",
            resources: ["work:account.read", "work:messages.read", "work:messages.edit"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_edit" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_edit at all or ask-changes, nothing is edited and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
      await assert.rejects(() => plugin.call("commit_edit", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(edits(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_edit is refused and nothing is edited", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    await assert.rejects(() => plugin.call("commit_edit", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(edits(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown edit plan id is PLAN_INVALID and edits nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_edit", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(edits(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed edit plan replays its first answer without editing again, and a failed edit plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_edit", { planId }))
    const second = answerOf(await plugin.call("commit_edit", { planId }))
    assert.deepEqual(second, first, "a completed edit plan answers its first result")
    assert.equal(edits(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ editFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(await failedPlugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_edit", { planId }), /RATE_LIMITED:/)
    assert.equal(edits(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_edit", { planId }), /PLAN_USED:/)
    assert.equal(edits(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("an edit plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing edited", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_edit", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(edits(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("plan_delete answers a planId and commit_delete, and commit_delete takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_delete")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(removals(fake).length, 0, "the preview deletes nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_delete", { planId, message: 1 }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_delete", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(removals(fake).length, 0, "a commit with another key deletes nothing")
    const committed = answerOf(await plugin.call("commit_delete", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_SAVED)
    assert.equal(committed["message_id"], 1)
    assert.equal(committed["deleted"], true)
    assert.equal(removals(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_delete at all and ask-changes and deletes after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_delete", { planId: String(preview["planId"]) }))
      assert.equal(committed["message_id"], 1, access)
      assert.equal(removals(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_delete")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_delete",
            resources: ["work:account.read", "work:messages.read", "work:messages.delete"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_delete" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_delete at all or ask-changes, nothing is deleted and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
      await assert.rejects(() => plugin.call("commit_delete", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(removals(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_delete is refused and nothing is deleted", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    await assert.rejects(() => plugin.call("commit_delete", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(removals(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown delete plan id is PLAN_INVALID and deletes nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_delete", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(removals(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed delete plan replays its first answer without deleting again, and a failed delete plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_delete", { planId }))
    const second = answerOf(await plugin.call("commit_delete", { planId }))
    assert.deepEqual(second, first, "a completed delete plan answers its first result")
    assert.equal(removals(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ removeFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(await failedPlugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_delete", { planId }), /RATE_LIMITED:/)
    assert.equal(removals(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_delete", { planId }), /PLAN_USED:/)
    assert.equal(removals(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("a delete plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing deleted", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_delete", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(removals(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("plan_edit and plan_delete ids are refused by the other commit and by the send commits, with nothing changed", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const editPreview = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    await assert.rejects(
      () => plugin.call("commit_delete", { planId: String(editPreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    await assert.rejects(
      () => plugin.call("commit_send", { planId: String(editPreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    assert.equal(removals(fake).length, 0)
    assert.equal(sends(fake).length, 0)
    const deletePreview = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    await assert.rejects(
      () => plugin.call("commit_edit", { planId: String(deletePreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    await assert.rejects(
      () => plugin.call("commit_send", { planId: String(deletePreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    assert.equal(edits(fake).length, 0)
    assert.equal(removals(fake).length, 0)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a commit_edit over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    const second = answerOf(await plugin.call("plan_edit", { account: "work", chat: WORK_SAVED, message: 1, text: TEXT }))
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_edit", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_edit", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: edit a message", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(edits(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a commit_delete over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    const second = answerOf(await plugin.call("plan_delete", { account: "work", chat: WORK_SAVED, message: 1 }))
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_delete", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_delete", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: delete a message", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(removals(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})
