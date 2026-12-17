/**
 * The send action through the real `register`: the preview mints a planId, the commit takes only `{ planId }`, and the
 * permission gate, plan store and account profile rules are the contract's own. The provider is the fake Telegram port
 * behind `handlersFor(runtimeFor(...))`, because `src/index.ts` builds its own provider.
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { mock, test } from "node:test"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { manifest } from "../../src/manifest.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import { cancels, drafts, edits, fakeTelegram, fileSends, inviteCalls, memberIdsOf, markReads, pollCalls, reactionCalls, removals, schedules, sends, WORK, WORK_USER, type FakeAccountData, type FakeTelegram, type TelegramCall } from "../support/fake.ts"
import { runtimeFor } from "../support/handlers.ts"
import { registered } from "../support/register.ts"

const WORK_GROUP = "-1000000700000001"
const WORK_SAVED = "1000002"
const TEXT = "A message from the register."
const PLAN_TTL_MS = 15 * 60 * 1000
const HOST_NOW = Date.parse("2026-12-01T12:00:00Z")
const HOST_AT = "2027-01-05T09:00:00Z"
const WORK_SCHEDULED_DATA: FakeAccountData = {
  ...WORK,
  scheduled: {
    [WORK_GROUP]: [
      {
        chatId: WORK_GROUP,
        id: 1,
        sendAt: Date.parse(HOST_AT) / 1000,
        out: true,
        from: { id: WORK_USER.id, name: WORK_USER.name },
        text: "A scheduled message from work.",
        files: [],
      },
    ],
  },
}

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

test("the plan_send answer through the register has only the seven public keys and carries no path or hash", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tg-host-send-"))
  const bytes = new TextEncoder().encode("invented host notes\n")
  await writeFile(join(folder, "notes.txt"), bytes)
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake, workingFolder: folder }), { access: "all" })
  try {
    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT, files: ["notes.txt"] }),
    )
    assert.deepEqual(Object.keys(preview).sort(), ["changes", "cost", "method", "output", "planId", "reaches", "trust"])
    assert.equal(Object.hasOwn(preview, "files"), false)
    assert.equal(Object.hasOwn(preview, "user"), false)
    const output = answerOf(preview["output"])
    assert.deepEqual(output["files"], [{ name: "notes.txt", size: bytes.length }])
    assert.equal(
      (preview["changes"] as readonly string[]).some((line) => line.includes('"notes.txt"')),
      true,
    )
    const json = JSON.stringify(preview)
    assert.equal(json.includes(createHash("sha256").update(bytes).digest("hex")), false)
    assert.equal(json.includes(basename(folder)), false)
    assert.equal(fileSends(fake).length, 0)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
    await rm(folder, { recursive: true, force: true })
  }
})

test("plan_send through the register refuses eleven files before the handler and plans ten", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tg-host-send-"))
  try {
    const names = Array.from({ length: 11 }, (_, index) => `file-${index + 1}.txt`)
    for (const name of names) await writeFile(join(folder, name), `invented ${name}\n`)
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake, workingFolder: folder }), { access: "all" })
    try {
      await assert.rejects(
        () => plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT, files: names }),
        /INPUT_INVALID:/,
      )
      assert.equal(fake.calls.length, 0, "the handler did not run")
      assert.equal(fileSends(fake).length, 0)
      assert.equal(sends(fake).length, 0)
      const planned = answerOf(
        await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT, files: names.slice(0, 10) }),
      )
      assert.equal(typeof planned["planId"], "string")
      assert.equal((answerOf(planned["output"])["files"] as readonly unknown[]).length, 10)
      assert.equal(fileSends(fake).length, 0)
      assert.equal(sends(fake).length, 0)
    } finally {
      await plugin.dispose()
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a send with one file through the register asks before the write, takes only { planId }, sends once and replays", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tg-host-send-"))
  const bytes = new TextEncoder().encode("invented host notes\n")
  await writeFile(join(folder, "notes.txt"), bytes)
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake, workingFolder: folder }), { access: "all" })
  try {
    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT, files: ["notes.txt"] }),
    )
    assert.equal(typeof preview["planId"], "string")
    assert.equal(fileSends(fake).length, 0, "the preview sends nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_send", { planId, to: "2100101" }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_send", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(fileSends(fake).length, 0, "a commit with another key sends nothing")
    const before = plugin.asked.length
    const committed = answerOf(await plugin.call("commit_send", { planId }))
    const asks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_send")
    assert.deepEqual(asks, [
      {
        sessionID: "ses_unit",
        agent: "build",
        action: "telegram.commit_send",
        resources: ["work:account.read", "work:messages.send"],
        save: ["work:*"],
        source: { type: "tool", messageID: "msg_unit", id: "call_commit_send" },
      },
    ])
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.deepEqual(fileSends(fake).map((call) => ({ alias: call.alias, input: call.input })), [
      {
        alias: "work",
        input: {
          chat: WORK_GROUP,
          caption: `${TEXT}\n\n${AGENT_LINE}`,
          files: [{ name: "notes.txt", bytes }],
        },
      },
    ])
    assert.equal(sends(fake).length, 0)
    const second = answerOf(await plugin.call("commit_send", { planId }))
    assert.deepEqual(second, committed, "a completed plan answers its first result")
    assert.equal(fileSends(fake).length, 1)
  } finally {
    await plugin.dispose()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a rejected ask for a send with one file sends nothing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tg-host-send-"))
  await writeFile(join(folder, "notes.txt"), new TextEncoder().encode("invented host notes\n"))
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake, workingFolder: folder }), {
    access: "all",
    answer: "deny",
  })
  try {
    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_GROUP, text: TEXT, files: ["notes.txt"] }),
    )
    const before = plugin.asked.length
    await assert.rejects(() => plugin.call("commit_send", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    const asks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_send")
    assert.equal(asks.length, 1)
    assert.deepEqual(asks[0]?.resources, ["work:account.read", "work:messages.send"])
    assert.equal(fileSends(fake).length, 0)
    assert.equal(sends(fake).length, 0)
  } finally {
    await plugin.dispose()
    await rm(folder, { recursive: true, force: true })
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

test("plan_reply takes every field the reply action input declares, the account included", async () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.reply")
  assert.ok(action !== undefined, "telegram.reply is declared")
  const properties = action.input["properties"] as Record<string, unknown>
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const input: Record<string, unknown> = {
      account: "work",
      external_id: `${WORK_GROUP}:2`,
      text: TEXT,
    }
    for (const name of Object.keys(input)) {
      assert.equal(Object.hasOwn(properties, name), true, `${name} is a declared property of the reply action input`)
    }
    const preview = answerOf(await plugin.call("plan_reply", input))
    assert.equal(typeof preview["planId"], "string")
    const committed = answerOf(await plugin.call("commit_reply", { planId: String(preview["planId"]) }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["reply_to"], 2)
    assert.equal(sends(fake).length, 1)
    const byFields: Record<string, unknown> = {
      account: "work",
      chat: WORK_GROUP,
      message: 2,
      text: TEXT,
    }
    for (const name of Object.keys(byFields)) {
      assert.equal(Object.hasOwn(properties, name), true, `${name} is a declared property of the reply action input`)
    }
    const secondPreview = answerOf(await plugin.call("plan_reply", byFields))
    assert.equal(typeof secondPreview["planId"], "string")
    assert.deepEqual(
      [...new Set([...Object.keys(input), ...Object.keys(byFields)])].sort(),
      Object.keys(properties).sort(),
    )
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

interface LocalPair {
  readonly plan: string
  readonly commit: string
  readonly resources: readonly string[]
  readonly shortfall: { readonly what: string; readonly fix: "sign_in"; readonly signIn: { readonly access: "write" } }
  readonly input: Readonly<Record<string, unknown>>
  readonly calls: (fake: FakeTelegram) => readonly TelegramCall[]
  readonly failureFake: (error: Error) => FakeTelegram
}

const LOCAL_PAIRS: readonly LocalPair[] = [
  {
    plan: "plan_mark_read",
    commit: "commit_mark_read",
    resources: ["work:account.read", "work:chats.mark_read"],
    shortfall: { what: "Telegram: mark a chat read", fix: "sign_in", signIn: { access: "write" } },
    input: { chat: WORK_GROUP },
    calls: markReads,
    failureFake: (error) => fakeTelegram({ markReadFailures: { work: error } }),
  },
  {
    plan: "plan_draft",
    commit: "commit_draft",
    resources: ["work:account.read", "work:drafts.save"],
    shortfall: { what: "Telegram: save a draft", fix: "sign_in", signIn: { access: "write" } },
    input: { chat: WORK_GROUP, text: TEXT },
    calls: drafts,
    failureFake: (error) => fakeTelegram({ draftFailures: { work: error } }),
  },
  {
    plan: "plan_note",
    commit: "commit_note",
    resources: ["work:account.read", "work:messages.send"],
    shortfall: { what: "Telegram: write a note to Saved Messages", fix: "sign_in", signIn: { access: "write" } },
    input: { text: TEXT },
    calls: sends,
    failureFake: (error) => fakeTelegram({ sendFailures: { work: error } }),
  },
  {
    plan: "plan_react",
    commit: "commit_react",
    resources: ["work:account.read", "work:messages.react"],
    shortfall: { what: "Telegram: add or remove a reaction", fix: "sign_in", signIn: { access: "write" } },
    input: { chat: WORK_GROUP, message: 2, emoji: "👍" },
    calls: reactionCalls,
    failureFake: (error) => fakeTelegram({ reactFailures: { work: error } }),
  },
]

test("each local plan answers a planId and its commit, and each commit takes only { planId }", async () => {
  for (const pair of LOCAL_PAIRS) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
    try {
      const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
      assert.equal(typeof preview["planId"], "string", pair.plan)
      assert.equal(preview["method"], pair.commit, pair.plan)
      assert.equal(preview["trust"], "untrusted", pair.plan)
      assert.equal(pair.calls(fake).length, 0, `${pair.plan} writes nothing`)
      const planId = String(preview["planId"])
      await assert.rejects(() => plugin.call(pair.commit, { planId, account: "work" }), /PLAN_INVALID:/, pair.commit)
      await assert.rejects(() => plugin.call(pair.commit, { planId, extra: true }), /PLAN_INVALID:/, pair.commit)
      assert.equal(pair.calls(fake).length, 0, `${pair.commit} with another key writes nothing`)
      const committed = answerOf(await plugin.call(pair.commit, { planId }))
      assert.equal(committed["account"], "work", pair.commit)
      assert.equal(pair.calls(fake).length, 1, pair.commit)
    } finally {
      await plugin.dispose()
    }
  }
})

test("the gate is asked for every local commit at all and ask-changes and writes after it allows", async () => {
  for (const pair of LOCAL_PAIRS) {
    for (const access of ["all", "ask-changes"] as const) {
      const fake = fakeTelegram()
      const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
      try {
        const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
        const before = plugin.asked.length
        const committed = answerOf(await plugin.call(pair.commit, { planId: String(preview["planId"]) }))
        assert.equal(committed["account"], "work", `${pair.commit} ${access}`)
        assert.equal(pair.calls(fake).length, 1, `${pair.commit} ${access}`)
        const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === `telegram.${pair.commit}`)
        assert.deepEqual(
          commitAsks,
          [
            {
              sessionID: "ses_unit",
              agent: "build",
              action: `telegram.${pair.commit}`,
              resources: [...pair.resources],
              save: ["work:*"],
              source: { type: "tool", messageID: "msg_unit", id: `call_${pair.commit}` },
            },
          ],
          `${pair.commit} ${access}`,
        )
      } finally {
        await plugin.dispose()
      }
    }
  }
})

test("when the gate rejects a local commit at all or ask-changes, nothing is written and the refusal is PERMISSION_DENIED", async () => {
  for (const pair of LOCAL_PAIRS) {
    for (const access of ["all", "ask-changes"] as const) {
      const fake = fakeTelegram()
      const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
      try {
        const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
        await assert.rejects(
          () => plugin.call(pair.commit, { planId: String(preview["planId"]) }),
          /PERMISSION_DENIED:/,
          `${pair.commit} ${access}`,
        )
        assert.equal(pair.calls(fake).length, 0, `${pair.commit} ${access}`)
      } finally {
        await plugin.dispose()
      }
    }
  }
})

test("with plugin access read-only each local commit is refused and writes nothing", async () => {
  for (const pair of LOCAL_PAIRS) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
    try {
      const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
      await assert.rejects(() => plugin.call(pair.commit, { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, pair.commit)
      assert.equal(pair.calls(fake).length, 0, pair.commit)
    } finally {
      await plugin.dispose()
    }
  }
})

test("an unknown local plan id is PLAN_INVALID and writes nothing", async () => {
  for (const pair of LOCAL_PAIRS) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }))
    try {
      await assert.rejects(() => plugin.call(pair.commit, { planId: "plan_nobody_made" }), /PLAN_INVALID:/, pair.commit)
      assert.equal(pair.calls(fake).length, 0, pair.commit)
    } finally {
      await plugin.dispose()
    }
  }
})

test("each completed local plan replays its first answer with one call, and a failed local plan is PLAN_USED", async () => {
  for (const pair of LOCAL_PAIRS) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }))
    try {
      const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
      const planId = String(preview["planId"])
      const first = answerOf(await plugin.call(pair.commit, { planId }))
      const second = answerOf(await plugin.call(pair.commit, { planId }))
      assert.deepEqual(second, first, `${pair.commit} replays its first result`)
      assert.equal(pair.calls(fake).length, 1, pair.commit)
    } finally {
      await plugin.dispose()
    }

    const failedFake = pair.failureFake(mustWait(30))
    const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
    try {
      const preview = answerOf(await failedPlugin.call(pair.plan, { account: "work", ...pair.input }))
      const planId = String(preview["planId"])
      await assert.rejects(() => failedPlugin.call(pair.commit, { planId }), /RATE_LIMITED:/, pair.commit)
      assert.equal(pair.calls(failedFake).length, 1, pair.commit)
      await assert.rejects(() => failedPlugin.call(pair.commit, { planId }), /PLAN_USED:/, pair.commit)
      assert.equal(pair.calls(failedFake).length, 1, pair.commit)
    } finally {
      await failedPlugin.dispose()
    }
  }
})

test("each local plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing written", async () => {
  mock.timers.enable({ apis: ["Date"] })
  try {
    for (const pair of LOCAL_PAIRS) {
      const fake = fakeTelegram()
      const plugin = await registered(runtimeFor(undefined, { provider: fake }))
      try {
        const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
        mock.timers.tick(PLAN_TTL_MS + 1)
        await assert.rejects(() => plugin.call(pair.commit, { planId: String(preview["planId"]) }), /PLAN_INVALID:/, pair.commit)
        assert.equal(pair.calls(fake).length, 0, pair.commit)
      } finally {
        await plugin.dispose()
      }
    }
  } finally {
    mock.timers.reset()
  }
})

test("a local plan id of one pair given to another pair's commit is refused and writes nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const plans: string[] = []
    for (const pair of LOCAL_PAIRS) {
      const preview = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
      plans.push(String(preview["planId"]))
    }
    for (let index = 0; index < LOCAL_PAIRS.length; index += 1) {
      const target = LOCAL_PAIRS[(index + 1) % LOCAL_PAIRS.length]
      const source = LOCAL_PAIRS[index]
      if (target === undefined || source === undefined) continue
      await assert.rejects(
        () => plugin.call(target.commit, { planId: String(plans[index]) }),
        /PLAN_INVALID:/,
        `${source.plan} given to ${target.commit}`,
      )
    }
    for (const pair of LOCAL_PAIRS) assert.equal(pair.calls(fake).length, 0, pair.commit)
  } finally {
    await plugin.dispose()
  }
})

test("each local commit over a Read-only account through the register is SCOPE_MISSING", async () => {
  for (const pair of LOCAL_PAIRS) {
    const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
    try {
      const first = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
      const second = answerOf(await plugin.call(pair.plan, { account: "work", ...pair.input }))
      const work = accounts["work"]
      assert.ok(work !== undefined)
      work["access"] = "read"
      await assert.rejects(() => plugin.call(pair.commit, { planId: String(first["planId"]) }), /SCOPE_MISSING:/, pair.commit)
      const failure = await rpcRefusal(() => plugin.rpc(pair.commit, { planId: String(second["planId"]) }))
      assert.match(failure.message, /^SCOPE_MISSING:/, pair.commit)
      assert.equal(failure.data?.["code"], "SCOPE_MISSING", pair.commit)
      assert.equal(failure.data?.["account"], "work", pair.commit)
      assert.deepEqual(failure.data?.["shortfall"], pair.shortfall, pair.commit)
      assert.equal(pair.calls(fake).length, 0, pair.commit)
    } finally {
      await plugin.dispose()
    }
  }
})

function scheduleRuntime(fake: FakeTelegram = fakeTelegram()) {
  return runtimeFor(undefined, { provider: fake, now: () => HOST_NOW })
}

test("plan_schedule answers a planId and commit_schedule, and commit_schedule takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(scheduleRuntime(fake), { access: "all" })
  try {
    const preview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_schedule")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(schedules(fake).length, 0, "the preview schedules nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_schedule", { planId, to: "2100101" }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_schedule", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(schedules(fake).length, 0, "a commit with another key schedules nothing")
    const committed = answerOf(await plugin.call("commit_schedule", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(committed["scheduled_id"], 1)
    assert.equal(schedules(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_schedule at all and ask-changes and schedules after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(scheduleRuntime(fake), { access })
    try {
      const preview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_schedule", { planId: String(preview["planId"]) }))
      assert.equal(committed["scheduled_id"], 1, access)
      assert.equal(schedules(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_schedule")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_schedule",
            resources: ["work:account.read", "work:messages.schedule"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_schedule" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_schedule at all or ask-changes, nothing is scheduled and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(scheduleRuntime(fake), { access, answer: "deny" })
    try {
      const preview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
      await assert.rejects(() => plugin.call("commit_schedule", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(schedules(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_schedule is refused and nothing is scheduled", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(scheduleRuntime(fake), { access: "read-only" })
  try {
    const preview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    await assert.rejects(() => plugin.call("commit_schedule", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(schedules(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown schedule plan id is PLAN_INVALID and schedules nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(scheduleRuntime(fake))
  try {
    await assert.rejects(() => plugin.call("commit_schedule", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(schedules(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed schedule plan replays its first answer without scheduling again, and a failed schedule plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(scheduleRuntime(fake))
  try {
    const preview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_schedule", { planId }))
    const second = answerOf(await plugin.call("commit_schedule", { planId }))
    assert.deepEqual(second, first, "a completed schedule plan answers its first result")
    assert.equal(schedules(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ scheduleFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(scheduleRuntime(failedFake))
  try {
    const preview = answerOf(await failedPlugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_schedule", { planId }), /RATE_LIMITED:/)
    assert.equal(schedules(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_schedule", { planId }), /PLAN_USED:/)
    assert.equal(schedules(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("a schedule plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing scheduled", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(scheduleRuntime(fake))
  try {
    const preview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_schedule", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(schedules(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("a plan_schedule id given to commit_schedule_cancel and a plan_schedule_cancel id given to commit_schedule are refused and change nothing", async () => {
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(scheduleRuntime(fake))
  try {
    const schedulePreview = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    await assert.rejects(
      () => plugin.call("commit_schedule_cancel", { planId: String(schedulePreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    assert.equal(cancels(fake).length, 0)
    const cancelPreview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    await assert.rejects(
      () => plugin.call("commit_schedule", { planId: String(cancelPreview["planId"]) }),
      /PLAN_INVALID:/,
    )
    assert.equal(schedules(fake).length, 0)
    assert.equal(cancels(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a commit_schedule over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake, now: () => HOST_NOW }), { accounts, access: "all" })
  try {
    const first = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    const second = answerOf(await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: TEXT, at: HOST_AT }))
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_schedule", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_schedule", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: schedule a message", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(schedules(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("plan_schedule_cancel answers a planId and commit_schedule_cancel, and commit_schedule_cancel takes only { planId }", async () => {
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_schedule_cancel")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(cancels(fake).length, 0, "the preview cancels nothing")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_schedule_cancel", { planId, scheduled: 1 }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_schedule_cancel", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(cancels(fake).length, 0, "a commit with another key cancels nothing")
    const committed = answerOf(await plugin.call("commit_schedule_cancel", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(committed["scheduled_id"], 1)
    assert.equal(committed["cancelled"], true)
    assert.equal(cancels(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_schedule_cancel at all and ask-changes and cancels after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_schedule_cancel", { planId: String(preview["planId"]) }))
      assert.equal(committed["scheduled_id"], 1, access)
      assert.equal(cancels(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_schedule_cancel")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_schedule_cancel",
            resources: ["work:account.read", "work:scheduled.read", "work:scheduled.cancel"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_schedule_cancel" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_schedule_cancel at all or ask-changes, nothing is cancelled and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
      await assert.rejects(
        () => plugin.call("commit_schedule_cancel", { planId: String(preview["planId"]) }),
        /PERMISSION_DENIED:/,
        access,
      )
      assert.equal(cancels(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_schedule_cancel is refused and nothing is cancelled", async () => {
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    await assert.rejects(() => plugin.call("commit_schedule_cancel", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(cancels(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown schedule cancel plan id is PLAN_INVALID and cancels nothing", async () => {
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_schedule_cancel", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(cancels(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed schedule cancel plan replays its first answer without cancelling again, and a failed plan is PLAN_USED", async () => {
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_schedule_cancel", { planId }))
    const second = answerOf(await plugin.call("commit_schedule_cancel", { planId }))
    assert.deepEqual(second, first, "a completed schedule cancel plan answers its first result")
    assert.equal(cancels(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA }, cancelFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(await failedPlugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_schedule_cancel", { planId }), /RATE_LIMITED:/)
    assert.equal(cancels(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_schedule_cancel", { planId }), /PLAN_USED:/)
    assert.equal(cancels(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("a schedule cancel plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing cancelled", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_schedule_cancel", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(cancels(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("a commit_schedule_cancel over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED_DATA } })
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    const second = answerOf(await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: 1 }))
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_schedule_cancel", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_schedule_cancel", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: cancel a scheduled message", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(cancels(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

const POLL_QUESTION = "Which day works for the release?"
const POLL_OPTIONS = ["Tuesday", "Thursday"]
const INVITE_USER = "2100101"

test("plan_poll answers a planId and commit_poll, and commit_poll takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_poll")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(pollCalls(fake).length, 0, "the preview creates no poll")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_poll", { planId, to: INVITE_USER }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_poll", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(pollCalls(fake).length, 0, "a commit with another key creates no poll")
    const committed = answerOf(await plugin.call("commit_poll", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(committed["message_id"], 3)
    assert.equal(pollCalls(fake).length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_poll at all and ask-changes and creates after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(
        await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
      )
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_poll", { planId: String(preview["planId"]) }))
      assert.equal(committed["message_id"], 3, access)
      assert.equal(pollCalls(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_poll")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_poll",
            resources: ["work:account.read", "work:polls.create"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_poll" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_poll at all or ask-changes, nothing is created and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(
        await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
      )
      await assert.rejects(() => plugin.call("commit_poll", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(pollCalls(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_poll is refused and nothing is created", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    await assert.rejects(() => plugin.call("commit_poll", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(pollCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown poll plan id is PLAN_INVALID and creates nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_poll", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(pollCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed poll plan replays its first answer without creating again, and a failed poll plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_poll", { planId }))
    const second = answerOf(await plugin.call("commit_poll", { planId }))
    assert.deepEqual(second, first, "a completed poll plan answers its first result")
    assert.equal(pollCalls(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ pollFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(
      await failedPlugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_poll", { planId }), /RATE_LIMITED:/)
    assert.equal(pollCalls(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_poll", { planId }), /PLAN_USED:/)
    assert.equal(pollCalls(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("a poll plan expires after fifteen minutes and its commit is PLAN_INVALID with nothing created", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_poll", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(pollCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("a plan_poll id given to commit_invite and a plan_invite id given to commit_poll are refused and change nothing", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const pollPreview = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    await assert.rejects(() => plugin.call("commit_invite", { planId: String(pollPreview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(inviteCalls(fake).length, 0)
    const invitePreview = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    await assert.rejects(() => plugin.call("commit_poll", { planId: String(invitePreview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(pollCalls(fake).length, 0)
    assert.equal(inviteCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a commit_poll over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    const second = answerOf(
      await plugin.call("plan_poll", { account: "work", to: WORK_GROUP, question: POLL_QUESTION, options: POLL_OPTIONS }),
    )
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_poll", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_poll", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: create a poll", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(pollCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("plan_invite answers a planId and commit_invite, and commit_invite takes only { planId }", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    assert.equal(typeof preview["planId"], "string")
    assert.ok(String(preview["planId"]).length > 0)
    assert.equal(preview["method"], "commit_invite")
    assert.equal(preview["trust"], "untrusted")
    assert.equal(inviteCalls(fake).length, 0, "the preview invites nobody")
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_invite", { planId, user: INVITE_USER }), /PLAN_INVALID:/)
    await assert.rejects(() => plugin.call("commit_invite", { planId, account: "work" }), /PLAN_INVALID:/)
    assert.equal(inviteCalls(fake).length, 0, "a commit with another key invites nobody")
    const committed = answerOf(await plugin.call("commit_invite", { planId }))
    assert.equal(committed["account"], "work")
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(committed["user_id"], INVITE_USER)
    assert.equal(committed["invited"], true)
    assert.equal(inviteCalls(fake).length, 1)
    assert.deepEqual(memberIdsOf(fake, "work", WORK_GROUP), [INVITE_USER])
  } finally {
    await plugin.dispose()
  }
})

test("the gate is asked for every commit_invite at all and ask-changes and invites after it allows", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access })
    try {
      const preview = answerOf(
        await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
      )
      const before = plugin.asked.length
      const committed = answerOf(await plugin.call("commit_invite", { planId: String(preview["planId"]) }))
      assert.equal(committed["user_id"], INVITE_USER, access)
      assert.equal(inviteCalls(fake).length, 1, access)
      const commitAsks = plugin.asked.slice(before).filter((ask) => ask.action === "telegram.commit_invite")
      assert.deepEqual(
        commitAsks,
        [
          {
            sessionID: "ses_unit",
            agent: "build",
            action: "telegram.commit_invite",
            resources: ["work:account.read", "work:chats.list", "work:members.invite"],
            save: ["work:*"],
            source: { type: "tool", messageID: "msg_unit", id: "call_commit_invite" },
          },
        ],
        access,
      )
    } finally {
      await plugin.dispose()
    }
  }
})

test("when the gate rejects a commit_invite at all or ask-changes, nobody is added and the refusal is PERMISSION_DENIED", async () => {
  for (const access of ["all", "ask-changes"] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access, answer: "deny" })
    try {
      const preview = answerOf(
        await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
      )
      await assert.rejects(() => plugin.call("commit_invite", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/, access)
      assert.equal(inviteCalls(fake).length, 0, access)
    } finally {
      await plugin.dispose()
    }
  }
})

test("with plugin access read-only the commit_invite is refused and nobody is added", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "read-only" })
  try {
    const preview = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    await assert.rejects(() => plugin.call("commit_invite", { planId: String(preview["planId"]) }), /PERMISSION_DENIED:/)
    assert.equal(inviteCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("an unknown invite plan id is PLAN_INVALID and adds nobody", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    await assert.rejects(() => plugin.call("commit_invite", { planId: "plan_nobody_made" }), /PLAN_INVALID:/)
    assert.equal(inviteCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})

test("a completed invite plan replays its first answer without inviting again, and a failed invite plan is PLAN_USED", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    const planId = String(preview["planId"])
    const first = answerOf(await plugin.call("commit_invite", { planId }))
    const second = answerOf(await plugin.call("commit_invite", { planId }))
    assert.deepEqual(second, first, "a completed invite plan answers its first result")
    assert.equal(inviteCalls(fake).length, 1)
  } finally {
    await plugin.dispose()
  }

  const failedFake = fakeTelegram({ inviteFailures: { work: mustWait(30) } })
  const failedPlugin = await registered(runtimeFor(undefined, { provider: failedFake }))
  try {
    const preview = answerOf(
      await failedPlugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    const planId = String(preview["planId"])
    await assert.rejects(() => failedPlugin.call("commit_invite", { planId }), /RATE_LIMITED:/)
    assert.equal(inviteCalls(failedFake).length, 1)
    await assert.rejects(() => failedPlugin.call("commit_invite", { planId }), /PLAN_USED:/)
    assert.equal(inviteCalls(failedFake).length, 1)
  } finally {
    await failedPlugin.dispose()
  }
})

test("an invite plan expires after fifteen minutes and its commit is PLAN_INVALID with nobody added", async () => {
  mock.timers.enable({ apis: ["Date"] })
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }))
  try {
    const preview = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    mock.timers.tick(PLAN_TTL_MS + 1)
    await assert.rejects(() => plugin.call("commit_invite", { planId: String(preview["planId"]) }), /PLAN_INVALID:/)
    assert.equal(inviteCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
    mock.timers.reset()
  }
})

test("a commit_invite over a Read-only account through the register is SCOPE_MISSING", async () => {
  const accounts: Record<string, Record<string, unknown>> = { work: {}, personal: {} }
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor({ accounts }, { provider: fake }), { accounts, access: "all" })
  try {
    const first = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    const second = answerOf(
      await plugin.call("plan_invite", { account: "work", chat: WORK_GROUP, user: INVITE_USER }),
    )
    const work = accounts["work"]
    assert.ok(work !== undefined)
    work["access"] = "read"
    await assert.rejects(() => plugin.call("commit_invite", { planId: String(first["planId"]) }), /SCOPE_MISSING:/)
    const failure = await rpcRefusal(() => plugin.rpc("commit_invite", { planId: String(second["planId"]) }))
    assert.match(failure.message, /^SCOPE_MISSING:/)
    assert.equal(failure.data?.["code"], "SCOPE_MISSING")
    assert.equal(failure.data?.["account"], "work")
    assert.deepEqual(failure.data?.["shortfall"], { what: "Telegram: invite a person to a group", fix: "sign_in", signIn: { access: "write" } })
    assert.equal(inviteCalls(fake).length, 0)
  } finally {
    await plugin.dispose()
  }
})
