/**
 * Programmatic fixture coverage for the real registered Telegram handlers over the existing fake port.
 *
 * The contract's generic synthetic host simulates HTTP fetch and MCP tools only. The bundled Telegram provider uses
 * MTProto directly, so the generic `runConformance` gate cannot yet drive it with `syntheticProviderFixture`; this
 * suite names that missing proof and exercises every action pair, `file_read` and the four feed cursors through the
 * real `register` and fake port instead. No connection, credential, sign-in or real provider call is made.
 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { syntheticProviderFixture, type SyntheticExpectedEffect } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { manifest } from "../../src/manifest.ts"
import type { FakeTelegram } from "../support/fake.ts"
import {
  CONFORMANCE_NOW_MS,
  POSTED_SEND,
  WORK_GROUP,
  PERSONAL_GROUP,
  conformanceFake,
  createTelegramSyntheticFixture,
  effectCalls,
  mismatchOf,
  prepareWorkingFolder,
  snapshotState,
  telegramConformanceCases,
  transitionMismatch,
  type ReadbackContext,
  type TelegramConformanceCase,
} from "../support/conformance-fixture.ts"
import { runtimeFor } from "../support/handlers.ts"
import { registered, type Registered } from "../support/register.ts"

type Answer = Record<string, unknown>

function answerOf(value: unknown): Answer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Answer
}

async function refusal(action: () => Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  try {
    await action()
  } catch (error) {
    const held = error as { readonly data?: { readonly code?: unknown }; readonly code?: unknown }
    const message = error instanceof Error ? error.message : String(error)
    const code = String(held.data?.code ?? held.code ?? /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1] ?? "")
    return { code, message }
  }
  assert.fail("expected a refusal")
}

async function openPlugin(
  fake: FakeTelegram,
  options: {
    readonly journalPath?: string
    readonly folder?: string
    readonly access?: "all" | "ask-changes" | "read-only"
    readonly answer?: "allow" | "deny"
  },
): Promise<Registered> {
  return registered(
    runtimeFor(undefined, {
      provider: fake,
      now: () => CONFORMANCE_NOW_MS,
      ...(options.folder === undefined ? {} : { workingFolder: options.folder }),
    }),
    {
      ...(options.journalPath === undefined ? {} : { journalPath: options.journalPath }),
      ...(options.access === undefined ? {} : { access: options.access }),
      ...(options.answer === undefined ? {} : { answer: options.answer }),
    },
  )
}

function expectedAskResources(method: string, account: string): readonly string[] {
  const entry = manifest.methods[method as keyof typeof manifest.methods]
  assert.ok(entry !== undefined, `manifest has no method ${method}`)
  return (entry.operations ?? []).map((operation) => `${account}:${operation}`).sort()
}

function askedFor(plugin: Registered, method: string, account: string): void {
  const action = `telegram.${method}`
  const asks = plugin.asked.filter((entry) => entry.action === action && entry.sessionID === "ses_unit")
  assert.ok(asks.length > 0, `${action} was checked by the permission gate`)
  const expected = expectedAskResources(method, account)
  for (const ask of asks) assert.deepEqual([...ask.resources].sort(), expected, `${action} resources`)
}

function prepareCase(caseItem: TelegramConformanceCase): { readonly root: string; readonly folder?: string; readonly journalPath: string } {
  const root = mkdtempSync(join(tmpdir(), "tg-conformance-"))
  const journalPath = join(root, "execution.sqlite")
  if (!caseItem.useFolder) return { root, journalPath }
  const folder = join(root, "working")
  prepareWorkingFolder(caseItem.id, folder)
  return { root, folder, journalPath }
}

async function runPlanCommitCase(caseItem: TelegramConformanceCase): Promise<void> {
  const location = prepareCase(caseItem)
  const fake = conformanceFake()
  try {
    let plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "ask-changes",
      answer: "deny",
    })
    const before = await snapshotState(fake, location.folder)
    const otherBefore = answerOf(answerOf(before["accounts"])[caseItem.other])
    let planId = ""
    let committed: Answer = {}
    try {
      assert.ok(caseItem.effect.operation.trim() !== "", `${caseItem.id} fixture effect names an operation`)
      assert.equal(caseItem.effect.operation, caseItem.effectOperation, `${caseItem.id} fixture effect operation`)
      assert.equal(caseItem.effect.account, caseItem.account, `${caseItem.id} fixture effect account`)
      assert.equal(caseItem.effect.target, caseItem.effectTarget, `${caseItem.id} fixture effect target`)

      const preview = answerOf(await plugin.call(caseItem.plan, caseItem.planInput))
      assert.equal(preview["method"], caseItem.commit, `${caseItem.id} preview method`)
      planId = String(preview["planId"])
      assert.ok(planId.length > 0, `${caseItem.id} planId`)
      assert.equal(mismatchOf(preview["output"], caseItem.expectedPreviewOutput, `${caseItem.id} preview output`), undefined)
      assert.equal(effectCalls(fake, caseItem.expectedProvider.method, caseItem.expectedProvider.alias).length, 0)

      const declined = await refusal(() => plugin.rpc(caseItem.commit as string, { planId }))
      assert.equal(declined.code, "PERMISSION_DENIED", `${caseItem.id} declined ask`)
      askedFor(plugin, caseItem.commit as string, caseItem.account)
      assert.equal(effectCalls(fake, caseItem.expectedProvider.method, caseItem.expectedProvider.alias).length, 0)
      assert.equal(await snapshotStateAndCheckDecline(fake, location.folder, before), true)

      plugin.setAnswer("allow")
      committed = answerOf(await plugin.rpc(caseItem.commit as string, { planId }))
      assert.equal(mismatchOf(committed, caseItem.expectedResult, `${caseItem.id} result`), undefined)
      askedFor(plugin, caseItem.commit as string, caseItem.account)

      const calls = effectCalls(fake, caseItem.expectedProvider.method, caseItem.expectedProvider.alias)
      assert.equal(calls.length, 1, `${caseItem.id} one provider effect attempt`)
      assert.equal(mismatchOf(calls[0], caseItem.expectedProvider, `${caseItem.id} provider argument`), undefined)

      const after = await snapshotState(fake, location.folder)
      assert.equal(transitionMismatch(before, after, caseItem.effect.state), undefined, `${caseItem.id} fixture state transition`)
      assert.equal(mismatchOf(answerOf(answerOf(after["accounts"])[caseItem.other]), otherBefore, `${caseItem.id} other alias`), undefined)
      const readbackContext: ReadbackContext = { plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) }
      const readback = await caseItem.readback(readbackContext)
      assert.equal(mismatchOf(readback, caseItem.expectedReadback, `${caseItem.id} readback`), undefined)
    } finally {
      await plugin.dispose()
    }
    const afterReadback = await snapshotState(fake, location.folder)

    plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "all",
    })
    try {
      const replay = answerOf(await plugin.rpc(caseItem.commit as string, { planId }))
      assert.equal(mismatchOf(replay, committed, `${caseItem.id} restart replay result`), undefined)
      assert.equal(effectCalls(fake, caseItem.expectedProvider.method, caseItem.expectedProvider.alias).length, 1)
      const replayState = await snapshotState(fake, location.folder)
      assert.equal(mismatchOf(replayState, afterReadback, `${caseItem.id} replay state`), undefined)
    } finally {
      await plugin.dispose()
    }
  } finally {
    rmSync(location.root, { recursive: true, force: true })
  }
}

async function snapshotStateAndCheckDecline(fake: FakeTelegram, folder: string | undefined, before: Record<string, unknown>): Promise<boolean> {
  const afterDecline = await snapshotState(fake, folder)
  return mismatchOf(afterDecline, before, "decline changed state") === undefined
}

async function runFileReadCase(caseItem: TelegramConformanceCase): Promise<void> {
  const location = prepareCase(caseItem)
  const fake = conformanceFake()
  try {
    let plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "ask-changes",
      answer: "deny",
    })
    const before = await snapshotState(fake, location.folder)
    const otherBefore = answerOf(answerOf(before["accounts"])[caseItem.other])
    try {
      assert.equal(caseItem.effect.account, caseItem.account)
      assert.equal(caseItem.effect.target, caseItem.effectTarget)
      const denied = await refusal(() => plugin.rpc("file_read", caseItem.planInput))
      assert.equal(denied.code, "PERMISSION_DENIED")
      askedFor(plugin, "file_read", caseItem.account)
      assert.equal(effectCalls(fake, "download", caseItem.account).length, 0)
      assert.equal(mismatchOf(await snapshotState(fake, location.folder), before, "file_read decline state"), undefined)
    } finally {
      await plugin.dispose()
    }

    plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "all",
    })
    try {
      const read = answerOf(await plugin.rpc("file_read", caseItem.planInput))
      assert.equal(mismatchOf(read, caseItem.expectedResult, "file_read result"), undefined)
      const downloads = effectCalls(fake, "download", caseItem.account)
      assert.equal(downloads.length, 1, "file_read downloads once")
      assert.equal(mismatchOf(downloads[0], caseItem.expectedProvider, "file_read provider argument"), undefined)
      const after = await snapshotState(fake, location.folder)
      assert.equal(transitionMismatch(before, after, caseItem.effect.state), undefined, "file_read fixture transition")
      assert.equal(mismatchOf(answerOf(answerOf(after["accounts"])[caseItem.other]), otherBefore, "file_read other alias"), undefined)
      const readback = await caseItem.readback({ plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) })
      assert.equal(mismatchOf(readback, caseItem.expectedReadback, "file_read readback"), undefined)
    } finally {
      await plugin.dispose()
    }
    const afterRead = await snapshotState(fake, location.folder)

    plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "all",
    })
    try {
      const repeated = await refusal(() => plugin.rpc("file_read", caseItem.planInput))
      assert.equal(repeated.code, "INPUT_INVALID")
      assert.match(repeated.message, /already fetched/)
      assert.equal(effectCalls(fake, "download", caseItem.account).length, 2, "file_read repeated call records a second attempt")
      const afterRepeat = await snapshotState(fake, location.folder)
      assert.equal(mismatchOf(afterRepeat, afterRead, "file_read repeated call state"), undefined)
    } finally {
      await plugin.dispose()
    }
  } finally {
    rmSync(location.root, { recursive: true, force: true })
  }
}

test("the public syntheticProviderFixture factory covers the 18 pairs, file_read and four distinct cursors", async () => {
  const built = await createTelegramSyntheticFixture()
  const fixture = built.fixture
  assert.equal(fixture.plugin, "telegram")
  assert.deepEqual(fixture.accounts.map((account) => account.alias), ["work", "personal"])
  const pairs = manifest.actions.map((action) => action.commit).sort()
  assert.equal(pairs.length, 18)
  assert.deepEqual(Object.keys(fixture.expectedEffects).sort(), [...pairs, "file_read"].sort())
  assert.deepEqual(
    Object.keys(fixture.inputs).sort(),
    [...manifest.actions.map((action) => action.preview), "file_read", "events_list", "direct_list", "mentions_list", "saved_list"].sort(),
  )
  for (const account of fixture.accounts) assert.match(String(account.credential ?? ""), /^synthetic-/)
  const accepted = await telegramConformanceCases(fixture)
  assert.equal(accepted.fixture, fixture)
  assert.equal(accepted.cases.length, 19)
  assert.equal(accepted.cases.filter((item) => item.commit === undefined).length, 1)
  assert.deepEqual(accepted.cursors.map((cursor) => cursor.method).sort(), ["direct_list", "events_list", "mentions_list", "saved_list"])
  assert.equal(new Set(accepted.cursors.map((cursor) => cursor.method)).size, 4)
  assert.equal(new Set(accepted.cases.map((item) => item.account)).size, 2)

  const state = await snapshotState(conformanceFake())
  assert.equal(mismatchOf(state, fixture.state, "fixture initial state"), undefined)
})

test("every action pair and file_read observes decline, one attempt, exact argument/result, readback and restart replay", async () => {
  const { fixture } = await createTelegramSyntheticFixture()
  const accepted = await telegramConformanceCases(fixture)
  for (const caseItem of [...accepted.cases, accepted.extraSendFiles]) {
    if (caseItem.commit === undefined) await runFileReadCase(caseItem)
    else await runPlanCommitCase(caseItem)
  }
})

test("four distinct cursors resume after restart, keep their source and refuse another alias or method", async () => {
  const { fixture } = await createTelegramSyntheticFixture()
  const accepted = await telegramConformanceCases(fixture)
  assert.deepEqual(accepted.cursors.map((cursor) => cursor.id), ["events", "direct", "mentions", "saved"])
  const seenCursors = new Set<string>()
  for (const cursorCase of accepted.cursors) {
    const fake = cursorCase.fake()
    const root = mkdtempSync(join(tmpdir(), "tg-conformance-cursor-"))
    const firstPlugin = await openPlugin(fake, { journalPath: join(root, "one.sqlite"), access: "all" })
    let cursor = ""
    try {
      const page = answerOf(await firstPlugin.call(cursorCase.method, cursorCase.input))
      const events = page["events"] as readonly Record<string, unknown>[]
      assert.equal(events[0]?.["external_id"], cursorCase.expectedFirst, `${cursorCase.method} first page`)
      assert.equal(events[0]?.["account"], "work", `${cursorCase.method} first account`)
      assert.equal(page["more"], true, `${cursorCase.method} first page has more`)
      cursor = String(page["cursor"])
      assert.ok(cursor.length > 0)
      assert.equal(seenCursors.has(cursor), false, `${cursorCase.method} cursor is distinct`)
      seenCursors.add(cursor)
    } finally {
      await firstPlugin.dispose()
    }

    const secondPlugin = await openPlugin(fake, { journalPath: join(root, "two.sqlite"), access: "all" })
    let secondCursor = ""
    try {
      const second = answerOf(await secondPlugin.call(cursorCase.method, { ...cursorCase.input, cursor }))
      const events = second["events"] as readonly Record<string, unknown>[]
      assert.equal(events[0]?.["external_id"], cursorCase.expectedSecond, `${cursorCase.method} second page after restart`)
      assert.equal(events[0]?.["account"], "work")
      const ids = answerOf(events[0]?.["ids"])
      assert.equal(String(ids["chatId"]), cursorCase.expectedSecond.split(":")[0])
      assert.equal(String(ids["messageId"]), cursorCase.expectedSecond.split(":")[1])
      secondCursor = String(second["cursor"])
      assert.notEqual(secondCursor, cursor)
    } finally {
      await secondPlugin.dispose()
    }

    const thirdPlugin = await openPlugin(fake, { journalPath: join(root, "three.sqlite"), access: "all" })
    try {
      const wrongAlias = await refusal(() =>
        thirdPlugin.call(cursorCase.method, { ...cursorCase.input, account: "personal", cursor: secondCursor }),
      )
      assert.equal(wrongAlias.code, "CURSOR_INVALID", `${cursorCase.method} refuses another alias`)
      const wrongMethod = cursorCase.method === "events_list" ? "direct_list" : "events_list"
      const wrongMethodInput =
        wrongMethod === "events_list"
          ? { account: "work", scope: { chats: ["-1000000800000001"] }, cursor: secondCursor, limit: 1 }
          : { account: "work", cursor: secondCursor, limit: 1 }
      const wrong = await refusal(() => thirdPlugin.call(wrongMethod, wrongMethodInput))
      assert.equal(wrong.code, "CURSOR_INVALID", `${cursorCase.method} cursor refuses another method`)
      const tampered = await refusal(() =>
        thirdPlugin.call(cursorCase.method, { ...cursorCase.input, cursor: `${secondCursor.slice(0, -2)}xx` }),
      )
      assert.equal(tampered.code, "CURSOR_INVALID", `${cursorCase.method} refuses a tampered cursor`)
    } finally {
      await thirdPlugin.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test("deliberate wrong answers for account, target, argument, result, state and duplicate effect fail the checks", async () => {
  const { fixture } = await createTelegramSyntheticFixture()
  const accepted = await telegramConformanceCases(fixture)
  const sendCase = accepted.cases.find((item) => item.id === "send") as TelegramConformanceCase
  const root = mkdtempSync(join(tmpdir(), "tg-conformance-wrong-"))
  const fake = conformanceFake()
  try {
    const plugin = await openPlugin(fake, { journalPath: join(root, "execution.sqlite"), access: "ask-changes", answer: "allow" })
    let committed: Answer = {}
    const before = await snapshotState(fake)
    try {
      const preview = answerOf(await plugin.call(sendCase.plan, sendCase.planInput))
      const planId = String(preview["planId"])
      const wrongCommit = await refusal(() => plugin.rpc(sendCase.commit as string, { planId, account: "personal" }))
      assert.equal(wrongCommit.code, "PLAN_INVALID")
      committed = answerOf(await plugin.rpc(sendCase.commit as string, { planId }))
    } finally {
      await plugin.dispose()
    }
    const calls = effectCalls(fake, sendCase.expectedProvider.method, sendCase.expectedProvider.alias)
    const after = await snapshotState(fake)
    assert.equal(calls.length, 1)
    const call = calls[0]
    assert.ok(call !== undefined)

    assert.notEqual(mismatchOf(call, { ...call, alias: "personal" }, "wrong account"), undefined)
    assert.notEqual(mismatchOf(call, { ...call, input: { ...(call.input as object), chat: PERSONAL_GROUP } }, "wrong target"), undefined)
    assert.notEqual(mismatchOf(call, { ...call, input: { chat: WORK_GROUP, text: `${POSTED_SEND}!` } }, "wrong argument"), undefined)
    assert.notEqual(mismatchOf(calls, [call, call], "duplicate effect"), undefined)
    assert.notEqual(mismatchOf(committed, { ...committed, message_id: 999 }, "wrong result"), undefined)
    const afterMessage = answerOf(answerOf(answerOf(after["accounts"])["work"])["messages"])[WORK_GROUP] as Record<string, unknown>
    const wrongState = { ...sendCase.effect.state, after: { ...(afterMessage["6"] as object), text: "wrong" } }
    assert.notEqual(transitionMismatch(before, after, wrongState), undefined)

    const wrongFixture = syntheticProviderFixture({
      plugin: fixture.plugin,
      accounts: fixture.accounts,
      state: fixture.state,
      inputs: fixture.inputs,
      expectedEffects: {
        ...fixture.expectedEffects,
        commit_mark_read: { ...(fixture.expectedEffects["commit_mark_read"] as SyntheticExpectedEffect), account: "personal" },
      },
    })
    const wrongCases = await telegramConformanceCases(wrongFixture)
    const markRead = wrongCases.cases.find((item) => item.id === "mark_read") as TelegramConformanceCase
    assert.notEqual(markRead.effect.account, markRead.account, "wrong fixture account is detected by the fixture check")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

