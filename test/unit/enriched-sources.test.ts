/**
 * Unit tests for the five enriched v2 sources: `telegram.chats.list` (`chats_snapshot`), `telegram.inbox`
 * (`inbox_snapshot`), `telegram.folders` (`folders_snapshot`), `telegram.scheduled` (`scheduled_snapshot`), and
 * `telegram.saved` (`saved_list`).
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { decodeBoundCursor, encodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { checkOutput } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import { fakeTelegram, SERVICE_TEXT, WORK, WORK_USER, type FakeAccountData } from "../support/fake.ts"
import { FIXTURE_NOW, run, runtimeFor } from "../support/handlers.ts"

const WORK_GROUP = "-1000000700000001"
const WORK_PRIVATE = "2100101"
const SINCE = "2026-11-18T00:00:00Z"
const FAKE_SECRET = ["ghp_", "1234567890abcdef1234567890abcdef1234"].join("")

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

test("chats_snapshot returns a valid contract table snapshot with all nine columns and hides the service chat", async () => {
  const data: FakeAccountData = {
    ...WORK,
    chats: [
      ...WORK.chats,
      {
        id: SERVICE_CHAT_ID,
        kind: "user",
        title: "Service Notices",
        unread: 3,
        mentions: 1,
        lastMessageAt: 1795000999,
      },
      {
        id: "-1000000700000099",
        kind: "supergroup",
        title: `Ops ${FAKE_SECRET}`,
        unread: 0,
        mentions: 0,
        archived: true,
        muted: true,
        lastMessageAt: 1795000100,
      },
    ],
  }
  const fake = fakeTelegram({ data: { work: data } })
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })
  const answer = (await run(runtime, "chats_snapshot", { source: "chats-list", limit: 50 }, "work")) as {
    readonly account: string
    readonly asOf: string
    readonly data: { readonly columns: ReadonlyArray<{ readonly key: string }>; readonly rows: readonly Record<string, unknown>[]; readonly rowCount: number }
    readonly trust: string
  }
  assert.equal(answer.account, "work")
  assert.equal(answer.trust, "untrusted")
  assert.equal(answer.asOf, new Date(FIXTURE_NOW).toISOString())
  const checked = checkOutput("table", answer.data)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.deepEqual(
    answer.data.columns.map((column) => column.key),
    ["id", "title", "kind", "username", "unread", "mentions", "last_activity", "archived", "muted"],
  )
  assert.equal(answer.data.rows.some((row) => row["id"] === SERVICE_CHAT_ID), false)
  const archivedRow = answer.data.rows.find((row) => row["id"] === "-1000000700000099")
  assert.ok(archivedRow !== undefined)
  assert.equal(archivedRow["archived"], true)
  assert.equal(archivedRow["muted"], true)
  assert.equal(String(archivedRow["title"]).includes(FAKE_SECRET), false, "secrets in titles are screened")
  assert.equal(fake.calls.some((call) => call.method === "markRead"), false)

  const badSource = await refusalOf(() => run(runtime, "chats_snapshot", { source: "wrong" }, "work"))
  assert.equal(badSource.code, "SOURCE_UNKNOWN")
})

test("inbox_snapshot returns a valid contract inbox snapshot listing only unread chats and mentions", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })
  const answer = (await run(runtime, "inbox_snapshot", { source: "inbox" }, "work")) as {
    readonly account: string
    readonly asOf: string
    readonly data: {
      readonly unread: number
      readonly items: ReadonlyArray<Record<string, unknown>>
    }
    readonly trust: string
  }
  assert.equal(answer.account, "work")
  assert.equal(answer.trust, "untrusted")
  const checked = checkOutput("inbox", answer.data)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.ok(answer.data.unread > 0)
  assert.ok(answer.data.items.length > 0)
  for (const item of answer.data.items) {
    assert.notEqual(item["id"], SERVICE_CHAT_ID)
    assert.ok(Number(item["count"] ?? 0) > 0 || item["important"] === true)
    if (item["url"] !== undefined) assert.match(String(item["url"]), /^https:\/\/t\.me\//)
  }
  assert.equal(fake.calls.some((call) => call.method === "history"), false, "inbox_snapshot reads no messages")
})

test("folders_snapshot returns a valid contract list snapshot of dialog folders", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })
  const answer = (await run(runtime, "folders_snapshot", { source: "folders" }, "work")) as {
    readonly account: string
    readonly asOf: string
    readonly data: { readonly items: ReadonlyArray<{ readonly id: string; readonly text: string }>; readonly editable: boolean }
    readonly trust: string
  }
  assert.equal(answer.account, "work")
  assert.equal(answer.trust, "untrusted")
  const checked = checkOutput("list", answer.data)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(answer.data.editable, false)
  assert.ok(answer.data.items.length > 0)
  assert.equal(answer.data.items[0]?.id, "1")
})

test("scheduled_snapshot returns a valid contract list snapshot for single chat, scope.chats and omitted-scope aggregation", async () => {
  const seeded: FakeAccountData = {
    ...WORK,
    scheduled: {
      [WORK_GROUP]: [
        {
          chatId: WORK_GROUP,
          id: 2,
          sendAt: 1_800_000_200,
          out: true,
          from: { id: WORK_USER.id, name: WORK_USER.name },
          text: "Later team update.",
          files: [],
        },
      ],
      [WORK_PRIVATE]: [
        {
          chatId: WORK_PRIVATE,
          id: 1,
          sendAt: 1_800_000_100,
          out: true,
          from: { id: WORK_USER.id, name: WORK_USER.name },
          text: `Earlier ping ${FAKE_SECRET}`,
          files: [],
        },
      ],
    },
  }
  const fake = fakeTelegram({ data: { work: seeded } })
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })

  const all = (await run(runtime, "scheduled_snapshot", { source: "scheduled" }, "work")) as {
    readonly data: { readonly items: ReadonlyArray<{ readonly id: string; readonly text: string; readonly due: string }>; readonly editable: boolean }
  }
  const checked = checkOutput("list", all.data)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.deepEqual(
    all.data.items.map((item) => item.id),
    [`${WORK_PRIVATE}:1`, `${WORK_GROUP}:2`],
    "soonest scheduled message comes first across chats",
  )
  assert.equal(all.data.items[0]?.text.includes(FAKE_SECRET), false, "secrets in scheduled messages are screened")

  const single = (await run(runtime, "scheduled_snapshot", { chat: WORK_GROUP }, "work")) as {
    readonly data: { readonly items: ReadonlyArray<{ readonly id: string }> }
  }
  assert.deepEqual(single.data.items.map((item) => item.id), [`${WORK_GROUP}:2`])

  const scoped = (await run(runtime, "scheduled_snapshot", { scope: { chats: [WORK_PRIVATE] } }, "work")) as {
    readonly data: { readonly items: ReadonlyArray<{ readonly id: string }> }
  }
  assert.deepEqual(scoped.data.items.map((item) => item.id), [`${WORK_PRIVATE}:1`])

  const both = await refusalOf(() => run(runtime, "scheduled_snapshot", { chat: WORK_GROUP, scope: { chats: [WORK_GROUP] } }, "work"))
  assert.equal(both.code, "INPUT_INVALID")
})

test("saved_list streams personal Saved Messages with cursor pagination, secret screening and no scope", async () => {
  const fake = fakeTelegram()
  fake.arrive("work", {
    chatId: WORK_USER.id,
    date: Math.floor(FIXTURE_NOW / 1000) - 60,
    out: true,
    text: "Second saved note.",
  })
  fake.arrive("work", {
    chatId: WORK_USER.id,
    date: Math.floor(FIXTURE_NOW / 1000) - 30,
    out: true,
    text: `Secret token ${FAKE_SECRET}`,
  })
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })

  const first = (await run(runtime, "saved_list", { source: "saved", since: SINCE, limit: 1 }, "work")) as {
    readonly source: string
    readonly account: string
    readonly events: ReadonlyArray<Record<string, unknown>>
    readonly cursor: string
    readonly more: boolean
  }
  assert.equal(first.source, "saved")
  assert.equal(first.account, "work")
  assert.equal(first.events.length, 1)
  assert.equal(first.more, true)
  const labels = first.events[0]?.["labels"] as readonly string[]
  assert.ok(labels.includes("saved"))
  assert.ok(labels.includes("self"))
  const decoded = decodeBoundCursor({ plugin: "telegram", source: "saved", account: "work" }, first.cursor)
  assert.equal(decoded.ok, true)
  if (decoded.ok) {
    assert.equal(Object.hasOwn(decoded.state, "c"), false, "saved_list cursor carries no redundant owner chat id")
    assert.equal(JSON.stringify(decoded.state).includes(WORK_USER.id), false, "saved_list cursor hides the raw owner id")
    assert.deepEqual(Object.keys(decoded.state).sort(), ["i", "o", "t"])
    const withChat = encodeBoundCursor(
      { plugin: "telegram", source: "saved", account: "work" },
      { o: decoded.state["o"], t: decoded.state["t"], c: WORK_USER.id, i: decoded.state["i"] },
    )
    const badShape = await refusalOf(() => run(runtime, "saved_list", { cursor: withChat }, "work"))
    assert.equal(badShape.code, "CURSOR_INVALID")
  }

  const second = (await run(runtime, "saved_list", { source: "saved", cursor: first.cursor, limit: 10 }, "work")) as {
    readonly events: ReadonlyArray<Record<string, unknown>>
    readonly refused?: ReadonlyArray<Record<string, unknown>>
    readonly more: boolean
  }
  assert.equal(second.events.length, 1)
  assert.equal(second.events[0]?.["text"], "Second saved note.")
  assert.equal(second.refused?.length, 1, "the secret message is refused, not returned in events")
  assert.equal(JSON.stringify(second).includes(FAKE_SECRET), false)
  assert.equal(JSON.stringify(second).includes(SERVICE_TEXT), false)
  assert.equal(second.more, false)

  const wrongAccount = await refusalOf(() => run(runtime, "saved_list", { cursor: first.cursor }, "personal"))
  assert.equal(wrongAccount.code, "CURSOR_INVALID")

  const withScope = await refusalOf(() => run(runtime, "saved_list", { scope: { chats: [WORK_USER.id] } }, "work"))
  assert.equal(withScope.code, "INPUT_INVALID")

  const missingSaved = fakeTelegram({
    data: {
      work: {
        ...WORK,
        chats: WORK.chats.filter((chat) => chat.id !== WORK_USER.id),
        messages: Object.fromEntries(Object.entries(WORK.messages).filter(([chatId]) => chatId !== WORK_USER.id)),
      },
    },
  })
  const missing = await refusalOf(() =>
    run(runtimeFor(undefined, { provider: missingSaved, now: () => FIXTURE_NOW }), "saved_list", { since: SINCE }, "work"),
  )
  assert.equal(missing.code, "INPUT_INVALID")
  assert.match(missing.what, /Saved Messages chat could not be read/)
  assert.equal(missing.message.includes(WORK_USER.id), false, "saved_list refusal hides the raw owner id")
})
