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
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  isTrustedSyntheticFixture,
  syntheticProviderFixture,
  type SyntheticExpectedEffect,
  type SyntheticProviderFixture,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { manifest } from "../../src/manifest.ts"
import { fakeTelegram, type FakeTelegram } from "../support/fake.ts"
import {
  CONFORMANCE_NOW_MS,
  PERSONAL_GROUP,
  PERSONAL_PRIVATE,
  POSTED_SEND,
  WORK_GROUP,
  conformanceData,
  conformanceFake,
  expectedStateAfter,
  mutationAttemptsSince,
  prepareWorkingFolder,
  snapshotState,
  telegramConformanceCases,
  transitionMismatch,
  type ReadbackContext,
  type TelegramConformanceCase,
} from "../support/conformance-fixture.ts"
import { createFixture } from "./synthetic-fixture.ts"
import { runtimeFor } from "../support/handlers.ts"
import { registered, type PermissionCheck, type Registered } from "../support/register.ts"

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

/** Run one invocation and require its own fresh evaluated ask and decision for the named method. */
async function freshAsk(
  plugin: Registered,
  method: string,
  account: string,
  expectedDecision: "allow" | "deny",
  invocation: () => Promise<unknown>,
): Promise<{ readonly value?: unknown; readonly refusal?: { readonly code: string; readonly message: string } }> {
  const start = plugin.permissionChecks.length
  let value: unknown
  let refused: { readonly code: string; readonly message: string } | undefined
  try {
    value = await invocation()
  } catch (error) {
    const held = error as { readonly data?: { readonly code?: unknown }; readonly code?: unknown }
    const message = error instanceof Error ? error.message : String(error)
    const code = String(held.data?.code ?? held.code ?? /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1] ?? "")
    refused = { code, message }
  }
  const checks = plugin.permissionChecks
    .slice(start)
    .filter((entry: PermissionCheck) => entry.action === `telegram.${method}`)
  assert.equal(checks.length, 1, `${method} has one fresh permission check for this invocation`)
  const check = checks[0] as PermissionCheck
  assert.deepEqual([...check.resources].sort(), expectedAskResources(method, account), `${method} ask resources`)
  assert.equal(check.effect, "ask", `${method} evaluated as an ask`)
  assert.equal(check.required || check.ruleEffect === "ask", true, `${method} ask came from a rule or required metadata`)
  assert.equal(check.decision, expectedDecision, `${method} fresh decision`)
  assert.equal(check.allowed, expectedDecision === "allow", `${method} fresh allowed flag`)
  if (expectedDecision === "deny") {
    assert.ok(refused !== undefined, `${method} denied invocation refused`)
    assert.equal(refused.code, "PERMISSION_DENIED", `${method} denial code`)
  } else {
    assert.notEqual(refused?.code, "PERMISSION_DENIED", `${method} allowed invocation did not fail permission`)
  }
  return { ...(value === undefined ? {} : { value }), ...(refused === undefined ? {} : { refusal: refused }) }
}

async function bracketedRefusal(
  fake: FakeTelegram,
  folder: string | undefined,
  expectedState: unknown,
  label: string,
  action: () => Promise<unknown>,
): Promise<{ readonly code: string; readonly message: string }> {
  stateMismatch(await snapshotState(fake, folder), expectedState, `${label} pre-refusal state`)
  const marker = fake.calls.length
  const refused = await refusal(action)
  const attempts = mutationAttemptsSince(fake, marker)
  assert.equal(mismatchOf(attempts, [], `${label} mutation attempts`), undefined)
  stateMismatch(await snapshotState(fake, folder), expectedState, `${label} post-refusal state`)
  return refused
}

function requireCursor(value: unknown, label: string): string {
  assert.equal(typeof value, "string", `${label} must be a typed string`)
  assert.ok(typeof value === "string" && value.trim().length > 0, `${label} must be nonempty`)
  assert.notEqual(value, "undefined", `${label} must not stringify an absent value`)
  assert.notEqual(value, "null", `${label} must not stringify null`)
  assert.notEqual(value, "NaN", `${label} must not stringify a non-number`)
  return value
}

function prepareCase(caseItem: TelegramConformanceCase): { readonly root: string; readonly folder?: string; readonly journalPath: string } {
  const root = mkdtempSync(join(tmpdir(), "tg-conformance-"))
  const journalPath = join(root, "execution.sqlite")
  if (!caseItem.useFolder) return { root, journalPath }
  const folder = join(root, "working")
  prepareWorkingFolder(caseItem.id, folder)
  return { root, folder, journalPath }
}

function stateMismatch(actual: unknown, expected: unknown, stage: string): void {
  const problem = mismatchOf(actual, expected, stage)
  assert.equal(problem, undefined, problem)
}

function mismatchOf(actual: unknown, expected: unknown, label: string): string | undefined {
  try {
    assert.deepEqual(actual, expected)
    return undefined
  } catch (error) {
    return `${label}: ${error instanceof Error ? error.message : String(error)}`
  }
}

async function runPlanCommitCase(caseItem: TelegramConformanceCase, initialState: Readonly<Record<string, unknown>>): Promise<void> {
  const location = prepareCase(caseItem)
  const fake = conformanceFake()
  try {
    let plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "ask-changes",
      answer: "deny",
    })
    let planId = ""
    let committed: Answer = {}
    try {
      assert.equal(caseItem.effect.operation, caseItem.effectOperation, `${caseItem.id} fixture effect operation`)
      assert.equal(caseItem.effect.account, caseItem.account, `${caseItem.id} fixture effect account`)
      assert.equal(caseItem.effect.target, caseItem.effectTarget, `${caseItem.id} fixture effect target`)
      stateMismatch(await snapshotState(fake, location.folder), initialState, `${caseItem.id} initial state`)

      let marker = fake.calls.length
      const preview = answerOf(await plugin.call(caseItem.plan, caseItem.planInput))
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} preview mutation attempts`), undefined)
      stateMismatch(await snapshotState(fake, location.folder), initialState, `${caseItem.id} preview state`)
      assert.equal(preview["method"], caseItem.commit, `${caseItem.id} preview method`)
      planId = String(preview["planId"])
      assert.ok(planId.length > 0, `${caseItem.id} planId`)
      assert.equal(mismatchOf(preview["output"], caseItem.expectedPreviewOutput, `${caseItem.id} preview output`), undefined)

      marker = fake.calls.length
      const declined = await freshAsk(plugin, caseItem.commit as string, caseItem.account, "deny", () =>
        plugin.rpc(caseItem.commit as string, { planId }),
      )
      assert.equal(declined.refusal?.code, "PERMISSION_DENIED")
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} decline mutation attempts`), undefined)
      stateMismatch(await snapshotState(fake, location.folder), initialState, `${caseItem.id} decline state`)

      plugin.setAnswer("allow")
      marker = fake.calls.length
      const approved = await freshAsk(plugin, caseItem.commit as string, caseItem.account, "allow", () =>
        plugin.rpc(caseItem.commit as string, { planId }),
      )
      committed = answerOf(approved.value)
      assert.equal(mismatchOf(committed, caseItem.expectedResult, `${caseItem.id} result`), undefined)
      const attempts = mutationAttemptsSince(fake, marker)
      assert.equal(mismatchOf(attempts, [caseItem.expectedProvider], `${caseItem.id} approval mutation attempts`), undefined)
      const expectedApproved = expectedStateAfter(initialState, caseItem.id)
      stateMismatch(await snapshotState(fake, location.folder), expectedApproved, `${caseItem.id} approval state`)
      assert.equal(transitionMismatch(initialState, expectedApproved, caseItem.effect.state), undefined, `${caseItem.id} fixture transition`)

      marker = fake.calls.length
      const readbackContext: ReadbackContext = { plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) }
      const readback = await caseItem.readback(readbackContext)
      assert.equal(mismatchOf(readback, caseItem.expectedReadback, `${caseItem.id} readback`), undefined)
      const readbackAttemptsExpected =
        caseItem.id === "send_files"
          ? [{ method: "download", alias: "personal", input: { chat: PERSONAL_PRIVATE, id: 8, index: 0, maxBytes: 20 * 1024 * 1024 } }]
          : caseItem.id === "forward"
            ? [
                { method: "download", alias: "personal", input: { chat: PERSONAL_GROUP, id: 5, index: 0, maxBytes: 20 * 1024 * 1024 } },
                { method: "download", alias: "personal", input: { chat: PERSONAL_PRIVATE, id: 2, index: 0, maxBytes: 20 * 1024 * 1024 } },
              ]
            : []
      assert.equal(
        mismatchOf(mutationAttemptsSince(fake, marker), readbackAttemptsExpected, `${caseItem.id} readback mutation attempts`),
        undefined,
      )
      const expectedAfterReadback = expectedStateAfter(initialState, caseItem.id, { afterReadback: true })
      stateMismatch(await snapshotState(fake, location.folder), expectedAfterReadback, `${caseItem.id} readback state`)
    } finally {
      await plugin.dispose()
    }

    plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "all",
    })
    try {
      const marker = fake.calls.length
      const replay = answerOf(await plugin.rpc(caseItem.commit as string, { planId }))
      assert.equal(mismatchOf(replay, committed, `${caseItem.id} restart replay result`), undefined)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} replay mutation attempts`), undefined)
      stateMismatch(
        await snapshotState(fake, location.folder),
        expectedStateAfter(initialState, caseItem.id, { afterReadback: true }),
        `${caseItem.id} replay state`,
      )
    } finally {
      await plugin.dispose()
    }
  } finally {
    rmSync(location.root, { recursive: true, force: true })
  }
}

async function runFileReadCase(caseItem: TelegramConformanceCase, initialState: Readonly<Record<string, unknown>>): Promise<void> {
  const location = prepareCase(caseItem)
  const fake = conformanceFake()
  try {
    let plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "ask-changes",
      answer: "deny",
    })
    try {
      assert.equal(caseItem.effect.account, caseItem.account)
      assert.equal(caseItem.effect.target, caseItem.effectTarget)
      stateMismatch(await snapshotState(fake, location.folder), initialState, "file_read initial state")
      const marker = fake.calls.length
      const denied = await freshAsk(plugin, "file_read", caseItem.account, "deny", () => plugin.rpc("file_read", caseItem.planInput))
      assert.equal(denied.refusal?.code, "PERMISSION_DENIED")
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], "file_read decline mutation attempts"), undefined)
      stateMismatch(await snapshotState(fake, location.folder), initialState, "file_read decline state")
    } finally {
      await plugin.dispose()
    }

    plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "ask-changes",
      answer: "allow",
    })
    try {
      const marker = fake.calls.length
      const approved = await freshAsk(plugin, "file_read", caseItem.account, "allow", () => plugin.rpc("file_read", caseItem.planInput))
      const read = answerOf(approved.value)
      assert.equal(mismatchOf(read, caseItem.expectedResult, "file_read result"), undefined)
      assert.equal(
        mismatchOf(mutationAttemptsSince(fake, marker), [caseItem.expectedProvider], "file_read approval mutation attempts"),
        undefined,
      )
      const expectedAfter = expectedStateAfter(initialState, "file_read")
      stateMismatch(await snapshotState(fake, location.folder), expectedAfter, "file_read approval state")
      assert.equal(transitionMismatch(initialState, expectedAfter, caseItem.effect.state), undefined, "file_read fixture transition")
      const readback = await caseItem.readback({ plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) })
      assert.equal(mismatchOf(readback, caseItem.expectedReadback, "file_read readback"), undefined)
      stateMismatch(await snapshotState(fake, location.folder), expectedAfter, "file_read readback state")
    } finally {
      await plugin.dispose()
    }

    plugin = await openPlugin(fake, {
      ...(location.folder === undefined ? {} : { folder: location.folder }),
      journalPath: location.journalPath,
      access: "ask-changes",
      answer: "allow",
    })
    try {
      const marker = fake.calls.length
      const repeated = await freshAsk(plugin, "file_read", caseItem.account, "allow", () => plugin.rpc("file_read", caseItem.planInput))
      assert.equal(repeated.refusal?.code, "INPUT_INVALID")
      assert.match(repeated.refusal?.message ?? "", /already fetched/)
      const attempts = mutationAttemptsSince(fake, marker)
      assert.equal(mismatchOf(attempts, [caseItem.expectedProvider], "file_read repeated attempt"), undefined)
      stateMismatch(
        await snapshotState(fake, location.folder),
        expectedStateAfter(initialState, "file_read"),
        "file_read repeated call state",
      )
    } finally {
      await plugin.dispose()
    }
  } finally {
    rmSync(location.root, { recursive: true, force: true })
  }
}

test("the public syntheticProviderFixture factory covers the 18 pairs, file_read and four distinct cursors", async () => {
  let factoryCalls = 0
  const fixture = await createFixture((spec) => {
    factoryCalls += 1
    return syntheticProviderFixture(spec)
  })
  assert.equal(factoryCalls, 1)
  assert.equal(isTrustedSyntheticFixture(fixture), true)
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
  for (const caseItem of accepted.cases) {
    assert.equal(caseItem.effect.account, caseItem.account)
    assert.equal(caseItem.effect.target, caseItem.effectTarget)
    assert.equal(caseItem.effect.operation, caseItem.effectOperation)
  }
})

test("every action pair and file_read observes fresh asks, all mutation attempts, exact result/state/readback and restart replay", async () => {
  const fixture = await createFixture()
  const accepted = await telegramConformanceCases(fixture)
  for (const caseItem of [...accepted.cases, accepted.extraSendFiles]) {
    if (caseItem.commit === undefined) await runFileReadCase(caseItem, fixture.state)
    else await runPlanCommitCase(caseItem, fixture.state)
  }
})

test("four distinct cursors follow every page through restarts with typed nonrepeated cursors and exact final state", async () => {
  const fixture = await createFixture()
  const accepted = await telegramConformanceCases(fixture)
  assert.deepEqual(accepted.cursors.map((cursor) => cursor.id), ["events", "direct", "mentions", "saved"])
  const expectedOwner = { id: "telegram:1000002", label: "Bo Example" }
  const seenAcrossCases = new Set<string>()
  for (const cursorCase of accepted.cursors) {
    const fake = cursorCase.fake()
    const expectedState = await snapshotState(cursorCase.fake())
    const root = mkdtempSync(join(tmpdir(), "tg-conformance-cursor-"))
    const seenIds: string[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let pages = 0
    let more = true
    try {
      stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} initial state`)
      while (more) {
        pages += 1
        assert.ok(pages <= 20, `${cursorCase.method} page cap`)
        const plugin = await openPlugin(fake, { journalPath: join(root, `page-${pages}.sqlite`), access: "all" })
        try {
          const marker = fake.calls.length
          const input = cursor === undefined ? cursorCase.input : { ...cursorCase.input, cursor }
          const page = answerOf(await plugin.call(cursorCase.method, input))
          assert.equal(
            mismatchOf(mutationAttemptsSince(fake, marker), [], `${cursorCase.method} cursor read mutation attempts`),
            undefined,
          )
          assert.equal(page["account"], "work", `${cursorCase.method} page ${pages} account`)
          assert.equal(page["source"], cursorCase.source, `${cursorCase.method} page ${pages} source`)
          assert.equal(page["trust"], "untrusted", `${cursorCase.method} page ${pages} trust`)
          assert.deepEqual(page["owner"], expectedOwner, `${cursorCase.method} page ${pages} owner identity`)
          const events = page["events"] as readonly Record<string, unknown>[]
          assert.ok(events.length > 0, `${cursorCase.method} page ${pages} has at least one event`)
          for (const event of events) {
            const id = String(event["external_id"])
            assert.equal(seenIds.includes(id), false, `${cursorCase.method} repeated ${id}`)
            assert.equal(event["account"], "work", `${cursorCase.method} event account`)
            assert.equal(event["owner"], undefined, "unexpected event owner field")
            const [chatId, messageId] = id.split(":")
            assert.deepEqual(
              event["ids"],
              { chatId, messageId: Number(messageId), peerId: chatId, senderId: cursorCase.senderId },
              `${cursorCase.method} complete IDs for ${id}`,
            )
            seenIds.push(id)
          }
          const nextCursor = requireCursor(page["cursor"], `${cursorCase.method} page ${pages} cursor`)
          assert.equal(seenCursors.has(nextCursor), false, `${cursorCase.method} repeated cursor on page ${pages}`)
          assert.equal(seenAcrossCases.has(nextCursor), false, `${cursorCase.method} cursor is distinct from other sources`)
          seenCursors.add(nextCursor)
          seenAcrossCases.add(nextCursor)
          if (cursor !== undefined) assert.notEqual(nextCursor, cursor, `${cursorCase.method} continuation changes each step`)
          cursor = nextCursor
          more = page["more"] === true
          if (!more) assert.equal(page["more"], false, `${cursorCase.method} final more flag is boolean false`)
        } finally {
          await plugin.dispose()
        }
      }
      assert.equal(pages, cursorCase.expectedAll.length, `${cursorCase.method} one page per expected ID`)
      assert.equal(mismatchOf(seenIds, cursorCase.expectedAll, `${cursorCase.method} full ordered IDs`), undefined)
      assert.equal(seenIds[0], cursorCase.expectedFirst)
      assert.equal(seenIds[1], cursorCase.expectedSecond)
      assert.equal(new Set(seenIds).size, seenIds.length, `${cursorCase.method} IDs have no duplicates`)
      stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} final state`)

      const finalCursor = requireCursor(cursor, `${cursorCase.method} final cursor`)
      const emptyPlugin = await openPlugin(fake, { journalPath: join(root, "empty.sqlite"), access: "all" })
      let emptyCursor = ""
      try {
        const marker = fake.calls.length
        const emptyPage = answerOf(await emptyPlugin.call(cursorCase.method, { ...cursorCase.input, cursor: finalCursor }))
        assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${cursorCase.method} empty continuation attempts`), undefined)
        assert.deepEqual(emptyPage["events"], [], `${cursorCase.method} empty continuation events`)
        assert.equal(emptyPage["more"], false, `${cursorCase.method} empty continuation more`)
        assert.equal(emptyPage["account"], "work")
        assert.equal(emptyPage["source"], cursorCase.source)
        assert.deepEqual(emptyPage["owner"], expectedOwner, `${cursorCase.method} empty continuation owner`)
        emptyCursor = requireCursor(emptyPage["cursor"], `${cursorCase.method} empty continuation cursor`)
        assert.equal(emptyCursor, finalCursor, `${cursorCase.method} exact empty sentinel keeps the drained cursor`)
        stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} empty continuation state`)
      } finally {
        await emptyPlugin.dispose()
      }

      const expectedArrivalFake = cursorCase.fake()
      expectedArrivalFake.arrive("work", cursorCase.newArrival)
      const expectedStateAfterArrival = await snapshotState(expectedArrivalFake)
      fake.arrive("work", cursorCase.newArrival)
      stateMismatch(await snapshotState(fake), expectedStateAfterArrival, `${cursorCase.method} controlled arrival state`)
      const arrivalPlugin = await openPlugin(fake, { journalPath: join(root, "arrival.sqlite"), access: "all" })
      let cursorAfterNew = ""
      try {
        const marker = fake.calls.length
        const arrivalPage = answerOf(await arrivalPlugin.call(cursorCase.method, { ...cursorCase.input, cursor: emptyCursor }))
        assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${cursorCase.method} new-event continuation attempts`), undefined)
        const events = arrivalPage["events"] as readonly Record<string, unknown>[]
        assert.equal(events.length, 1, `${cursorCase.method} controlled new event returned once`)
        assert.equal(events[0]?.["external_id"], cursorCase.expectedNewEvent)
        assert.equal(events[0]?.["account"], "work")
        const [chatId, messageId] = cursorCase.expectedNewEvent.split(":")
        assert.deepEqual(
          events[0]?.["ids"],
          { chatId, messageId: Number(messageId), peerId: chatId, senderId: cursorCase.newSenderId },
          `${cursorCase.method} new event complete IDs`,
        )
        assert.equal(arrivalPage["more"], false, `${cursorCase.method} new event page more`)
        assert.equal(arrivalPage["account"], "work")
        assert.equal(arrivalPage["source"], cursorCase.source)
        assert.deepEqual(arrivalPage["owner"], expectedOwner, `${cursorCase.method} new event owner`)
        cursorAfterNew = requireCursor(arrivalPage["cursor"], `${cursorCase.method} new event cursor`)
        assert.equal(seenCursors.has(cursorAfterNew), false, `${cursorCase.method} new event cursor is nonrepeated`)
        seenCursors.add(cursorAfterNew)
        seenAcrossCases.add(cursorAfterNew)
        stateMismatch(await snapshotState(fake), expectedStateAfterArrival, `${cursorCase.method} new event state`)
      } finally {
        await arrivalPlugin.dispose()
      }

      const control = await openPlugin(fake, { journalPath: join(root, "control.sqlite"), access: "all" })
      try {
        const wrongAlias = await bracketedRefusal(fake, undefined, expectedStateAfterArrival, `${cursorCase.method} same source other alias`, () =>
          control.call(cursorCase.method, { ...cursorCase.input, account: "personal", cursor: cursorAfterNew }),
        )
        assert.equal(wrongAlias.code, "CURSOR_INVALID", `${cursorCase.method} refuses another alias`)
        const wrongMethod = cursorCase.method === "events_list" ? "direct_list" : "events_list"
        const wrongMethodInput =
          wrongMethod === "events_list"
            ? { account: "work", scope: { chats: ["-1000000800000001"] }, cursor: cursorAfterNew, limit: 1 }
            : { account: "work", cursor: cursorAfterNew, limit: 1 }
        const wrong = await bracketedRefusal(fake, undefined, expectedStateAfterArrival, `${cursorCase.method} other source`, () =>
          control.call(wrongMethod, wrongMethodInput),
        )
        assert.equal(wrong.code, "CURSOR_INVALID", `${cursorCase.method} cursor refuses another method`)
        if (cursorCase.method === "events_list") {
          const wrongScope = await bracketedRefusal(fake, undefined, expectedStateAfterArrival, `${cursorCase.method} same source other scope`, () =>
            control.call("events_list", { account: "work", scope: { chats: ["-1000000800000001"] }, cursor: cursorAfterNew, limit: 1 }),
          )
          assert.equal(wrongScope.code, "CURSOR_INVALID", "events cursor refuses another scope")
        }
        const tampered = await bracketedRefusal(fake, undefined, expectedStateAfterArrival, `${cursorCase.method} tampered cursor`, () =>
          control.call(cursorCase.method, { ...cursorCase.input, cursor: `${cursorAfterNew.slice(0, -2)}xx` }),
        )
        assert.equal(tampered.code, "CURSOR_INVALID", `${cursorCase.method} refuses a tampered cursor`)
      } finally {
        await control.dispose()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test("deliberate wrong-answer controls fail for fixture, trust, plugin, account, target, argument, result, state, duplicate effect, undefined cursor and undeclared mutations", async () => {
  const fixture = await createFixture()
  const accepted = await telegramConformanceCases(fixture)
  const sendCase = accepted.cases.find((item) => item.id === "send") as TelegramConformanceCase
  const root = mkdtempSync(join(tmpdir(), "tg-conformance-wrong-"))
  const fake = conformanceFake()
  try {
    const plugin = await openPlugin(fake, { journalPath: join(root, "execution.sqlite"), access: "ask-changes", answer: "allow" })
    let committed: Answer = {}
    const initialExpected = fixture.state
    stateMismatch(await snapshotState(fake), initialExpected, "wrong-controls initial state")
    try {
      const preview = answerOf(await plugin.call(sendCase.plan, sendCase.planInput))
      const planId = String(preview["planId"])
      const wrongCommit = await bracketedRefusal(fake, undefined, initialExpected, "wrong-account failed send", () =>
        plugin.rpc(sendCase.commit as string, { planId, account: "personal" }),
      )
      assert.equal(wrongCommit.code, "PLAN_INVALID")
      const approvalMarker = fake.calls.length
      const approved = await freshAsk(plugin, sendCase.commit as string, sendCase.account, "allow", () =>
        plugin.rpc(sendCase.commit as string, { planId }),
      )
      committed = answerOf(approved.value)
      assert.equal(
        mismatchOf(mutationAttemptsSince(fake, approvalMarker), [sendCase.expectedProvider], "approval mutation attempts"),
        undefined,
      )
      stateMismatch(await snapshotState(fake), expectedStateAfter(initialExpected, "send"), "approved send state")
    } finally {
      await plugin.dispose()
    }
    const calls = mutationAttemptsSince(fake, 0).filter(
      (call) => call.method === sendCase.expectedProvider.method && call.alias === sendCase.expectedProvider.alias,
    )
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
    assert.notEqual(transitionMismatch(initialExpected, after, wrongState), undefined)
    assert.throws(() => requireCursor(undefined, "missing continuation"), /typed string/)
    assert.throws(() => requireCursor("undefined", "absent continuation"), /absent value/)

    const stateBeforeMutation = await snapshotState(fake)
    const marker = fake.calls.length
    await fake.saveDraft("work", { chat: WORK_GROUP, text: "Undeclared draft." })
    assert.notEqual(
      mismatchOf(await snapshotState(fake), stateBeforeMutation, "undeclared draft full state"),
      undefined,
      "undeclared draft mutation on the correct account changes full expected state",
    )
    assert.notEqual(
      mismatchOf(mutationAttemptsSince(fake, marker), [], "undeclared draft mutation attempts"),
      undefined,
      "undeclared draft attempt is counted",
    )

    const personalFake = conformanceFake()
    const personalExpected = await snapshotState(personalFake)
    const personalMarker = personalFake.calls.length
    await personalFake.saveDraft("personal", { chat: PERSONAL_PRIVATE, text: "Injected before wrong-alias refusal." })
    assert.notEqual(
      mismatchOf(await snapshotState(personalFake), personalExpected, "personal draft before wrong-alias refusal state"),
      undefined,
      "personal-account mutation before a wrong-alias refusal is detected",
    )
    assert.equal(mutationAttemptsSince(personalFake, personalMarker).length, 1)
    assert.equal(mutationAttemptsSince(personalFake, personalMarker)[0]?.alias, "personal")

    const failingFake = fakeTelegram({
      data: conformanceData(),
      now: () => CONFORMANCE_NOW_MS,
      sendFailures: { work: new Error("synthetic failed mutation") },
    })
    const failingMarker = failingFake.calls.length
    await assert.rejects(() => failingFake.send("work", { chat: WORK_GROUP, text: POSTED_SEND }), /synthetic failed mutation/)
    const failedAttempts = mutationAttemptsSince(failingFake, failingMarker)
    assert.equal(failedAttempts.length, 1, "failed mutation attempt is counted")
    assert.equal(failedAttempts[0]?.method, "send")
    stateMismatch(await snapshotState(failingFake), fixture.state, "failed mutation applied state")

    const controlFake = conformanceFake()
    const controlExpected = await snapshotState(controlFake)
    const absentAccounts = structuredClone(fixture.state) as Record<string, unknown>
    delete absentAccounts["accounts"]
    const wrongStateFixture = syntheticProviderFixture({
      plugin: fixture.plugin,
      accounts: fixture.accounts,
      state: absentAccounts,
      inputs: fixture.inputs,
      expectedEffects: fixture.expectedEffects,
    })
    const wrongPluginFixture = syntheticProviderFixture({
      plugin: "wrong",
      accounts: fixture.accounts,
      state: fixture.state,
      inputs: fixture.inputs,
      expectedEffects: fixture.expectedEffects,
    })
    const emptyStateFixture = syntheticProviderFixture({
      plugin: fixture.plugin,
      accounts: fixture.accounts,
      state: {},
      inputs: fixture.inputs,
      expectedEffects: {
        ...fixture.expectedEffects,
        file_read: { ...(fixture.expectedEffects["file_read"] as SyntheticExpectedEffect), operation: "wrong.read" },
      },
    })
    const wrongFileReadFixture = syntheticProviderFixture({
      plugin: fixture.plugin,
      accounts: fixture.accounts,
      state: fixture.state,
      inputs: fixture.inputs,
      expectedEffects: {
        ...fixture.expectedEffects,
        file_read: { ...(fixture.expectedEffects["file_read"] as SyntheticExpectedEffect), operation: "wrong.read" },
      },
    })
    const wrongAccountFixture = syntheticProviderFixture({
      plugin: fixture.plugin,
      accounts: fixture.accounts,
      state: fixture.state,
      inputs: fixture.inputs,
      expectedEffects: {
        ...fixture.expectedEffects,
        commit_mark_read: { ...(fixture.expectedEffects["commit_mark_read"] as SyntheticExpectedEffect), account: "personal" },
      },
    })

    for (const [label, action] of [
      ["empty-state wrong-file_read fixture", () => telegramConformanceCases(emptyStateFixture)],
      ["wrong-file_read fixture", () => telegramConformanceCases(wrongFileReadFixture)],
      ["wrong-account fixture", () => telegramConformanceCases(wrongAccountFixture)],
      ["wrong-state deletion fixture", () => createFixture(() => wrongStateFixture)],
      ["wrong-plugin fixture", () => createFixture(() => wrongPluginFixture)],
      ["wrong-plugin cases", () => telegramConformanceCases(wrongPluginFixture)],
    ] as const) {
      const refused = await bracketedRefusal(controlFake, undefined, controlExpected, label, action)
      assert.equal(refused.code, "SYNTHETIC_FIXTURE_INVALID", label)
    }

    const notTrustedFactoryFixture = await bracketedRefusal(controlFake, undefined, controlExpected, "untrusted plain fixture", () =>
      createFixture(() => ({ kind: "synthetic-provider-fixture" }) as unknown as SyntheticProviderFixture),
    )
    assert.equal(notTrustedFactoryFixture.code, "SYNTHETIC_FIXTURE_UNTRUSTED")

    const frozenMutation = await bracketedRefusal(controlFake, undefined, controlExpected, "frozen spec mutation", () =>
      createFixture((spec) => {
        const state = (spec as unknown as { state: { accounts?: unknown } }).state
        delete state.accounts
        return syntheticProviderFixture(spec)
      }),
    )
    assert.ok(frozenMutation.message.length > 0, "mutating the supplied frozen spec is refused")

    const contractUrl = pathToFileURL(
      fileURLToPath(
        new URL("../../node_modules/@we-the-rebel-alliance/plugin-contract/dist/chunks/chunk-QVJLQOP7.js", import.meta.url),
      ),
    ).href
    const secondKit = (await import(`${contractUrl}?second-public-kit=1`)) as {
      readonly syntheticProviderFixture: typeof syntheticProviderFixture
      readonly isTrustedSyntheticFixture: (value: unknown) => boolean
    }
    const externalFixture = await createFixture(secondKit.syntheticProviderFixture)
    assert.equal(secondKit.isTrustedSyntheticFixture(externalFixture), true, "second public kit trusts its fixture")
    assert.equal(isTrustedSyntheticFixture(externalFixture), false, "fixture came from an actual second module instance")
    const externalCases = await telegramConformanceCases(externalFixture)
    assert.equal(externalCases.cases.length, 19)
    assert.equal(externalCases.fixture, externalFixture)
    const refusedVerifier = await bracketedRefusal(controlFake, undefined, controlExpected, "refused injected verifier", () =>
      telegramConformanceCases(externalFixture, () => false),
    )
    assert.equal(refusedVerifier.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const allowedVerifier = await telegramConformanceCases(externalFixture, (value) => value === externalFixture)
    assert.equal(allowedVerifier.fixture, externalFixture)
    const wrongKindFactory = await bracketedRefusal(controlFake, undefined, controlExpected, "wrong-kind factory", () =>
      createFixture(() => ({ kind: "wrong", plugin: "telegram" }) as unknown as SyntheticProviderFixture),
    )
    assert.equal(wrongKindFactory.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
