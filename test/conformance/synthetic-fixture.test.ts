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
import { eventHash, type SourceEvent } from "@we-the-rebel-alliance/plugin-contract/events"
import { manifest, packageName } from "../../src/manifest.ts"
import { fakeTelegram, type FakeTelegram } from "../support/fake.ts"
import {
  CONFORMANCE_NOW_MS,
  CONFORMANCE_T0,
  EFFECT_METHODS,
  PERSONAL_GROUP,
  PERSONAL_PRIVATE,
  POSTED_SEND,
  WORK_GROUP,
  conformanceData,
  conformanceFake,
  expectedRequestMethods,
  expectedStateAfter,
  mutationAttemptsSince,
  prepareWorkingFolder,
  requestTraceSince,
  snapshotState,
  telegramConformanceCases,
  transitionMismatch,
  type ReadbackContext,
  type TelegramConformanceCase,
} from "../support/conformance-fixture.ts"
import { createFixture } from "./synthetic-fixture.ts"
import { runtimeFor } from "../support/handlers.ts"
import { registered, type ChronologyEntry, type PermissionCheck, type Registered } from "../support/register.ts"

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

/** Require every protected provider attempt in a chronology slice to have a fresh allowed permission before it. */
function assertProtectedChronology(plugin: Registered, marker: number, label: string): void {
  const entries = plugin.chronology.slice(marker)
  const firstProvider = entries.findIndex((entry: ChronologyEntry) => entry.kind === "provider")
  const firstPermission = entries.findIndex((entry: ChronologyEntry) => entry.kind === "permission")
  if (firstProvider !== -1) {
    assert.ok(firstPermission !== -1 && firstPermission < firstProvider, `${label} permission precedes every provider request`)
  }
  let previousProtected = -1
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind !== "provider" || !EFFECT_METHODS.has(entry.method)) continue
    let permissionIndex = -1
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const possible = entries[earlier]
      if (possible?.kind === "permission") {
        permissionIndex = earlier
        break
      }
    }
    assert.ok(permissionIndex >= 0, `${label} protected ${entry.method} on ${entry.alias} has a permission before its attempt`)
    assert.ok(permissionIndex > previousProtected, `${label} protected ${entry.method} on ${entry.alias} has a fresh permission after the previous protected call`)
    const permission = entries[permissionIndex]
    assert.equal(permission?.kind, "permission")
    assert.equal(permission.allowed, true, `${label} protected ${entry.method} permission is allowed`)
    assert.equal(
      permission.action === "telegram.file_read" || permission.action.startsWith("telegram.commit_"),
      true,
      `${label} protected ${entry.method} is covered by a file_read or commit permission`,
    )
    previousProtected = index
  }
}

/** Run one invocation and require its own fresh evaluated ask and decision before any provider attempt. */
async function freshAsk(
  plugin: Registered,
  method: string,
  account: string,
  expectedDecision: "allow" | "deny",
  invocation: () => Promise<unknown>,
): Promise<{ readonly value?: unknown; readonly refusal?: { readonly code: string; readonly message: string } }> {
  const start = plugin.permissionChecks.length
  const chronologyStart = plugin.chronology.length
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
  const entries = plugin.chronology.slice(chronologyStart)
  const checks = plugin.permissionChecks
    .slice(start)
    .filter((entry: PermissionCheck) => entry.action === `telegram.${method}`)
  assert.equal(checks.length, 1, `${method} has one fresh permission check for this invocation`)
  const check = checks[0] as PermissionCheck
  const chronologyChecks = entries.filter(
    (entry): entry is Extract<ChronologyEntry, { readonly kind: "permission" }> =>
      entry.kind === "permission" && entry.action === `telegram.${method}`,
  )
  assert.equal(chronologyChecks.length, 1, `${method} has one permission event in chronology`)
  const chronological = chronologyChecks[0]
  assert.deepEqual([...(chronological?.resources ?? [])].sort(), expectedAskResources(method, account), `${method} chronological ask resources`)
  assert.equal(chronological?.effect, "ask", `${method} chronological evaluated as an ask`)
  assert.equal(chronological?.required || chronological?.ruleEffect === "ask", true, `${method} chronological ask came from a rule or required metadata`)
  assert.equal(chronological?.decision, expectedDecision, `${method} chronological fresh decision`)
  assert.equal(chronological?.allowed, expectedDecision === "allow", `${method} chronological fresh allowed flag`)
  assert.deepEqual(
    { ...(chronological ?? {}) },
    {
      kind: "permission",
      sessionID: check.sessionID,
      ...(check.agent === undefined ? {} : { agent: check.agent }),
      action: check.action,
      resources: [...check.resources],
      ...(check.source === undefined ? {} : { source: check.source }),
      ruleEffect: check.ruleEffect,
      effect: check.effect,
      required: check.required,
      decision: check.decision,
      allowed: check.allowed,
    },
    `${method} chronological permission matches the fresh check`,
  )
  assertProtectedChronology(plugin, chronologyStart, `${method} invocation`)
  assert.deepEqual([...check.resources].sort(), expectedAskResources(method, account), `${method} ask resources`)
  assert.equal(check.effect, "ask", `${method} evaluated as an ask`)
  assert.equal(check.required || check.ruleEffect === "ask", true, `${method} ask came from a rule or required metadata`)
  assert.equal(check.decision, expectedDecision, `${method} fresh decision`)
  assert.equal(check.allowed, expectedDecision === "allow", `${method} fresh allowed flag`)
  if (expectedDecision === "deny") {
    assert.ok(refused !== undefined, `${method} denied invocation refused`)
    assert.equal(refused.code, "PERMISSION_DENIED", `${method} denial code`)
    assert.equal(
      entries.some((entry: ChronologyEntry) => entry.kind === "provider"),
      false,
      `${method} denied invocation made no provider request`,
    )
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
  const trace = requestTraceSince(fake, marker)
  assert.equal(mismatchOf(trace, [], `${label} complete request trace`), undefined)
  assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${label} mutation attempts`), undefined)
  stateMismatch(await snapshotState(fake, folder), expectedState, `${label} post-refusal state`)
  return refused
}

function assertRequestMethods(
  fake: FakeTelegram,
  marker: number,
  caseId: string,
  stage: "preview" | "approval" | "readback",
  account: string,
): ReadonlyArray<{ readonly method: string; readonly alias: string; readonly input?: unknown }> {
  const trace = requestTraceSince(fake, marker)
  const base = expectedRequestMethods(caseId, stage)
  assert.ok(base !== undefined, `${caseId} ${stage} expected request methods`)
  const expected = stage === "preview" || (caseId === "file_read" && stage === "approval")
    ? [base[0] as string, "watch", ...base.slice(1)]
    : [...base]
  assert.equal(
    mismatchOf(
      trace.map((call) => ({ method: call.method, alias: call.alias })),
      expected.map((method) => ({ method, alias: account })),
      `${caseId} ${stage} complete ordered requests`,
    ),
    undefined,
  )
  return trace
}

function requireCursor(value: unknown, label: string): string {
  assert.equal(typeof value, "string", `${label} must be a typed string`)
  assert.ok(typeof value === "string" && value.trim().length > 0, `${label} must be nonempty`)
  assert.notEqual(value, "undefined", `${label} must not stringify an absent value`)
  assert.notEqual(value, "null", `${label} must not stringify null`)
  assert.notEqual(value, "NaN", `${label} must not stringify a non-number`)
  return value
}

function expectedCursorEvent(
  cursorCase: { readonly id: string; readonly source: string; readonly method: string },
  externalId: string,
  text: string,
  options: { readonly mentioned: boolean; readonly out: boolean; readonly senderId: string },
): SourceEvent {
  const colon = externalId.lastIndexOf(":")
  const chatId = externalId.slice(0, colon)
  const messageId = Number(externalId.slice(colon + 1))
  const senderName = options.senderId === "1000002" ? "Bo Example" : "Priya Example"
  let url: string | null = null
  const labels = [`chat:${chatId}`]
  if (options.mentioned) labels.push("mention")
  if (cursorCase.id === "events") {
    const username = chatId === "-1000000800000001" ? "cursor_alpha" : "cursor_beta"
    url = `https://t.me/${username}/${messageId}`
  } else if (cursorCase.id === "direct") {
    url = `tg://user?id=${chatId}`
    if (options.out) labels.push("self")
    else labels.push("direct")
    labels.push("dm", `channel:${chatId}`)
  } else if (cursorCase.id === "mentions") {
    if (chatId === "-1000000800000001") url = `https://t.me/c/999000800000001/${messageId}`
    labels.push("group", `channel:${chatId}`)
  } else {
    labels.push("saved")
    if (options.out) labels.push("self")
  }
  const withoutHash = {
    source: cursorCase.source,
    account: "work",
    external_id: externalId,
    kind: "message" as const,
    occurred_at: new Date(CONFORMANCE_T0 * 1000).toISOString(),
    thread: null,
    actors: [
      {
        role: "from" as const,
        id: `telegram:${options.senderId}`,
        name: senderName,
        ...(options.out ? { self: true } : {}),
      },
    ],
    title: text,
    text,
    url,
    labels,
    ids: { chatId, messageId, peerId: chatId, senderId: options.senderId },
  }
  return { ...withoutHash, hash: eventHash(withoutHash as unknown as SourceEvent) }
}

function expectedCursorPage(
  cursorCase: { readonly id: string; readonly source: string },
  events: readonly SourceEvent[],
  more: boolean,
): Record<string, unknown> {
  return {
    source: cursorCase.source,
    account: "work",
    owner: { id: "telegram:1000002", label: "Bo Example" },
    events,
    more,
    trust: "untrusted",
    ...(cursorCase.id === "events" ? { scope: { chats: ["-1000000800000001", "-1000000800000002"] } } : {}),
    plugin: packageName,
    asOf: new Date(CONFORMANCE_NOW_MS).toISOString(),
  }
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
      const previewChronology = plugin.chronology.length
      const preview = answerOf(await plugin.call(caseItem.plan, caseItem.planInput))
      assertProtectedChronology(plugin, previewChronology, `${caseItem.id} preview`)
      assertRequestMethods(fake, marker, caseItem.id, "preview", caseItem.account)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} preview mutation attempts`), undefined)
      stateMismatch(await snapshotState(fake, location.folder), initialState, `${caseItem.id} preview state`)
      assert.equal(preview["method"], caseItem.commit, `${caseItem.id} preview method`)
      planId = String(preview["planId"])
      assert.ok(planId.length > 0, `${caseItem.id} planId`)
      const previewAnswer = { ...preview }
      delete previewAnswer["planId"]
      assert.equal(
        mismatchOf(
          previewAnswer,
          { method: caseItem.commit, output: caseItem.expectedPreviewOutput, ...caseItem.expectedPlan },
          `${caseItem.id} complete preview answer`,
        ),
        undefined,
      )

      marker = fake.calls.length
      const declined = await freshAsk(plugin, caseItem.commit as string, caseItem.account, "deny", () =>
        plugin.rpc(caseItem.commit as string, { planId }),
      )
      assert.equal(declined.refusal?.code, "PERMISSION_DENIED")
      assert.equal(mismatchOf(requestTraceSince(fake, marker), [], `${caseItem.id} decline complete request trace`), undefined)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} decline mutation attempts`), undefined)
      stateMismatch(await snapshotState(fake, location.folder), initialState, `${caseItem.id} decline state`)

      plugin.setAnswer("allow")
      marker = fake.calls.length
      const approved = await freshAsk(plugin, caseItem.commit as string, caseItem.account, "allow", () =>
        plugin.rpc(caseItem.commit as string, { planId }),
      )
      committed = answerOf(approved.value)
      const approvalTrace = assertRequestMethods(fake, marker, caseItem.id, "approval", caseItem.account)
      assert.equal(mismatchOf(approvalTrace[approvalTrace.length - 1], caseItem.expectedProvider, `${caseItem.id} final approval request`), undefined)
      assert.equal(mismatchOf(committed, caseItem.expectedResult, `${caseItem.id} result`), undefined)
      const attempts = mutationAttemptsSince(fake, marker)
      assert.equal(mismatchOf(attempts, [caseItem.expectedProvider], `${caseItem.id} approval mutation attempts`), undefined)
      const expectedApproved = expectedStateAfter(initialState, caseItem.id)
      stateMismatch(await snapshotState(fake, location.folder), expectedApproved, `${caseItem.id} approval state`)
      assert.equal(transitionMismatch(initialState, expectedApproved, caseItem.effect.state), undefined, `${caseItem.id} fixture transition`)

      marker = fake.calls.length
      const readbackChronology = plugin.chronology.length
      const readbackContext: ReadbackContext = { plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) }
      const readback = await caseItem.readback(readbackContext)
      assertProtectedChronology(plugin, readbackChronology, `${caseItem.id} readback`)
      assertRequestMethods(fake, marker, caseItem.id, "readback", caseItem.account)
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
      assert.equal(mismatchOf(requestTraceSince(fake, marker), [], `${caseItem.id} replay complete request trace`), undefined)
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
      assert.equal(mismatchOf(requestTraceSince(fake, marker), [], "file_read decline complete request trace"), undefined)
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
      assertRequestMethods(fake, marker, "file_read", "approval", caseItem.account)
      assert.equal(mismatchOf(read, caseItem.expectedResult, "file_read result"), undefined)
      assert.equal(
        mismatchOf(mutationAttemptsSince(fake, marker), [caseItem.expectedProvider], "file_read approval mutation attempts"),
        undefined,
      )
      const expectedAfter = expectedStateAfter(initialState, "file_read")
      stateMismatch(await snapshotState(fake, location.folder), expectedAfter, "file_read approval state")
      assert.equal(transitionMismatch(initialState, expectedAfter, caseItem.effect.state), undefined, "file_read fixture transition")
      const readbackMarker = fake.calls.length
      const readback = await caseItem.readback({ plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) })
      assertRequestMethods(fake, readbackMarker, "file_read", "readback", caseItem.account)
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
      assertRequestMethods(fake, marker, "file_read", "approval", caseItem.account)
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
          const expectedEventId = cursorCase.expectedAll[pages - 1] as string
          const expectedText = cursorCase.id === "saved"
            ? expectedEventId.endsWith(":1")
              ? "Saved cursor one."
              : "Saved cursor two."
            : expectedEventId.endsWith(":1")
              ? "Cursor one."
              : "Cursor two."
          const expectedPage = expectedCursorPage(
            cursorCase,
            [
              expectedCursorEvent(cursorCase, expectedEventId, expectedText, {
                mentioned: cursorCase.id === "direct" || cursorCase.id === "mentions",
                out: cursorCase.id === "saved",
                senderId: cursorCase.senderId,
              }),
            ],
            pages < cursorCase.expectedAll.length,
          )
          const { cursor: _pageCursor, ...pageAnswer } = page
          assert.equal(
            mismatchOf(pageAnswer, expectedPage, `${cursorCase.method} page ${pages} complete answer`),
            undefined,
          )
          const trace = requestTraceSince(fake, marker)
          assert.ok(trace.length > 0, `${cursorCase.method} page ${pages} recorded reads`)
          assert.equal(trace.every((call) => call.alias === "work"), true, `${cursorCase.method} page ${pages} request aliases`)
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
        const { cursor: _emptyCursor, ...emptyAnswer } = emptyPage
        assert.equal(
          mismatchOf(emptyAnswer, expectedCursorPage(cursorCase, [], false), `${cursorCase.method} empty continuation complete answer`),
          undefined,
        )
        const emptyTrace = requestTraceSince(fake, marker)
        assert.equal(emptyTrace.every((call) => call.alias === "work"), true, `${cursorCase.method} empty continuation aliases`)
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
        {
          const { cursor: _arrivalCursor, ...arrivalAnswer } = arrivalPage
          const expectedArrivalPage = expectedCursorPage(
            cursorCase,
            [
              expectedCursorEvent(cursorCase, cursorCase.expectedNewEvent, cursorCase.newArrival.text ?? "", {
                mentioned: cursorCase.newArrival.mentioned === true,
                out: cursorCase.newArrival.out === true,
                senderId: cursorCase.newSenderId,
              }),
            ],
            false,
          )
          assert.equal(
            mismatchOf(arrivalAnswer, expectedArrivalPage, `${cursorCase.method} new event complete answer`),
            undefined,
          )
        }
        const arrivalTrace = requestTraceSince(fake, marker)
        assert.equal(arrivalTrace.every((call) => call.alias === "work"), true, `${cursorCase.method} new-event continuation aliases`)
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

test("documents the owner-substitution runtime gap for all four cursors pending a production fix", async () => {
  const fixture = await createFixture()
  const accepted = await telegramConformanceCases(fixture)
  const replacementUser = { id: "9990001", name: "Replacement Owner" }
  const replacementOwner = { id: "telegram:9990001", label: "Replacement Owner" }
  const oldOwner = { id: "telegram:1000002", label: "Bo Example" }
  for (const cursorCase of accepted.cursors) {
    const root = mkdtempSync(join(tmpdir(), "tg-conformance-owner-"))
    try {
      if (cursorCase.method === "saved_list") {
        const base = conformanceData()
        const oldSaved = [
          { chatId: "1000002", id: 1, date: 1796119200, out: true, from: { id: "1000002", name: "Bo Example" }, text: "Old saved one.", mentioned: false, files: [] },
          { chatId: "1000002", id: 2, date: 1796119200, out: true, from: { id: "1000002", name: "Bo Example" }, text: "Old saved two.", mentioned: false, files: [] },
        ]
        const replacementSaved = [
          { chatId: "9990001", id: 3, date: 1796119200, out: true, from: replacementUser, text: "Replacement saved.", mentioned: false, files: [] },
        ]
        const workData = {
          ...base.work,
          chats: [
            ...base.work.chats.filter((chat) => chat.id !== "1000002"),
            { id: "1000002", kind: "self" as const, title: "Saved Messages", unread: 0, mentions: 0, lastMessageAt: 1796119200 },
            { id: "9990001", kind: "self" as const, title: "Saved Messages", unread: 0, mentions: 0, lastMessageAt: 1796119200 },
          ],
          messages: { ...base.work.messages, "1000002": oldSaved, "9990001": replacementSaved },
        }
        const plain = cursorCase.fake()
        const plainRoot = mkdtempSync(join(tmpdir(), "tg-conformance-owner-plain-"))
        try {
          let plainSwitched = false
          const plainProvider = {
            ...plain,
            async user(alias: string, signal?: AbortSignal) {
              if (alias === "work" && plainSwitched) return replacementUser
              return plain.user(alias, signal)
            },
          }
          const first = await registered(runtimeFor(undefined, { provider: plainProvider, now: () => CONFORMANCE_NOW_MS }), {
            journalPath: join(plainRoot, "first.sqlite"),
            access: "all",
          })
          let firstCursor = ""
          try {
            const page = answerOf(await first.call("saved_list", cursorCase.input))
            assert.deepEqual(page["owner"], oldOwner)
            firstCursor = requireCursor(page["cursor"], "saved owner first cursor")
          } finally {
            await first.dispose()
          }
          plainSwitched = true
          const second = await registered(runtimeFor(undefined, { provider: plainProvider, now: () => CONFORMANCE_NOW_MS }), {
            journalPath: join(plainRoot, "second.sqlite"),
            access: "all",
          })
          try {
            const failed = await refusal(() => second.call("saved_list", { ...cursorCase.input, cursor: firstCursor }))
            assert.equal(failed.code, "INPUT_INVALID", "saved_list without a replacement chat fails on the new saved chat id")
          } finally {
            await second.dispose()
          }
        } finally {
          rmSync(plainRoot, { recursive: true, force: true })
        }
        const fake = fakeTelegram({
          data: { work: workData, personal: base.personal },
          now: () => CONFORMANCE_NOW_MS,
        })
        let switched = false
        const provider = {
          ...fake,
          async user(alias: string, signal?: AbortSignal) {
            if (alias === "work" && switched) return replacementUser
            return fake.user(alias, signal)
          },
        }
        const first = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
          journalPath: join(root, "saved-first.sqlite"),
          access: "all",
        })
        let savedCursor = ""
        try {
          const page = answerOf(await first.call("saved_list", cursorCase.input))
          assert.deepEqual(page["owner"], oldOwner)
          savedCursor = requireCursor(page["cursor"], "saved replacement first cursor")
        } finally {
          await first.dispose()
        }
        switched = true
        const second = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
          journalPath: join(root, "saved-second.sqlite"),
          access: "all",
        })
        try {
          const page = answerOf(await second.call("saved_list", { ...cursorCase.input, cursor: savedCursor }))
          assert.deepEqual(page["owner"], replacementOwner, "saved_list accepts the previous cursor under the replacement owner")
          assert.equal(page["account"], "work")
          assert.equal(page["source"], "saved")
        } finally {
          await second.dispose()
        }
        continue
      }
      const fake = cursorCase.fake()
      let switched = false
      const provider = {
        ...fake,
        async user(alias: string, signal?: AbortSignal) {
          if (alias === "work" && switched) return replacementUser
          return fake.user(alias, signal)
        },
      }
      const first = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
        journalPath: join(root, "first.sqlite"),
        access: "all",
      })
      let cursor = ""
      try {
        const page = answerOf(await first.call(cursorCase.method, cursorCase.input))
        assert.deepEqual(page["owner"], oldOwner)
        cursor = requireCursor(page["cursor"], `${cursorCase.method} owner first cursor`)
      } finally {
        await first.dispose()
      }
      switched = true
      const second = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
        journalPath: join(root, "second.sqlite"),
        access: "all",
      })
      try {
        const page = answerOf(await second.call(cursorCase.method, { ...cursorCase.input, cursor }))
        assert.deepEqual(page["owner"], replacementOwner, `${cursorCase.method} accepts the previous cursor under the replacement owner`)
        assert.equal(page["account"], "work")
        assert.equal(page["source"], cursorCase.source)
      } finally {
        await second.dispose()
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

    const traceFake = conformanceFake()
    const mutableInput = {
      chat: WORK_GROUP,
      caption: "trace caption",
      files: [{ name: "trace.txt", bytes: new Uint8Array([1, 2, 3]) }],
    }
    const traceMarker = traceFake.calls.length
    await traceFake.sendFiles("work", mutableInput)
    const recorded = requestTraceSince(traceFake, traceMarker)
    assert.equal(recorded.length, 1)
    const recordedInput = answerOf(recorded[0]?.input)
    assert.equal(recordedInput["chat"], WORK_GROUP)
    assert.equal(recordedInput["caption"], "trace caption")
    const recordedFiles = recordedInput["files"] as ReadonlyArray<Record<string, unknown>>
    assert.deepEqual(Array.from(recordedFiles[0]?.["bytes"] as Uint8Array), [1, 2, 3])
    mutableInput.chat = "changed after record"
    mutableInput.files[0] = { name: "changed.txt", bytes: new Uint8Array([9]) }
    assert.throws(() => {
      recordedInput["chat"] = "changed through returned view"
    }, TypeError)
    const viewBytes = recordedFiles[0]?.["bytes"] as Uint8Array
    viewBytes[0] = 9
    const reread = requestTraceSince(traceFake, traceMarker)
    const rereadInput = answerOf(reread[0]?.input)
    assert.equal(rereadInput["chat"], WORK_GROUP, "recorded request keeps immutable original input")
    const rereadFiles = rereadInput["files"] as ReadonlyArray<Record<string, unknown>>
    assert.deepEqual(Array.from(rereadFiles[0]?.["bytes"] as Uint8Array), [1, 2, 3])
    assert.equal(rereadFiles[0]?.["name"], "trace.txt")

    const nullFake = conformanceFake()
    const nullMarker = nullFake.calls.length
    await assert.rejects(() => nullFake.sendFiles("work", null as never), TypeError)
    const nullTrace = requestTraceSince(nullFake, nullMarker)
    assert.equal(nullTrace.length, 1, "refused sendFiles with explicit null is recorded at entry")
    assert.equal(nullTrace[0]?.method, "sendFiles")
    assert.equal(nullTrace[0]?.alias, "work")
    assert.equal(nullTrace[0]?.input, null)

    const malformedFake = conformanceFake()
    const malformedMarker = malformedFake.calls.length
    await assert.rejects(() => malformedFake.sendFiles("work", { chat: WORK_GROUP, caption: "bad", files: null } as never), TypeError)
    const malformedTrace = requestTraceSince(malformedFake, malformedMarker)
    assert.equal(malformedTrace.length, 1, "malformed sendFiles is recorded at entry")
    assert.deepEqual(answerOf(malformedTrace[0]?.input), { chat: WORK_GROUP, caption: "bad", files: null })

    const extraReadsFake = conformanceFake()
    const extraMarker = extraReadsFake.calls.length
    for (let index = 0; index < 8; index += 1) await extraReadsFake.user("personal")
    const extraTrace = requestTraceSince(extraReadsFake, extraMarker)
    assert.equal(extraTrace.length, 8)
    assert.equal(extraTrace.every((call) => call.method === "user" && call.alias === "personal"), true)
    assert.notEqual(
      mismatchOf(extraTrace.map((call) => ({ method: call.method, alias: call.alias })), [], "extra personal reads"),
      undefined,
    )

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
    const noVerifier = await bracketedRefusal(controlFake, undefined, controlExpected, "second module without verifier", () =>
      createFixture(secondKit.syntheticProviderFixture),
    )
    assert.equal(noVerifier.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const externalFixture = await createFixture(secondKit.syntheticProviderFixture, secondKit.isTrustedSyntheticFixture)
    assert.equal(secondKit.isTrustedSyntheticFixture(externalFixture), true)
    assert.equal(isTrustedSyntheticFixture(externalFixture), false)
    const noLocalTrust = await bracketedRefusal(controlFake, undefined, controlExpected, "second module fixture without verifier", () =>
      telegramConformanceCases(externalFixture),
    )
    assert.equal(noLocalTrust.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const externalCases = await telegramConformanceCases(externalFixture, secondKit.isTrustedSyntheticFixture)
    assert.equal(externalCases.cases.length, 19)
    assert.equal(externalCases.fixture, externalFixture)
    const refusedVerifier = await bracketedRefusal(controlFake, undefined, controlExpected, "refused injected verifier", () =>
      telegramConformanceCases(externalFixture, () => false),
    )
    assert.equal(refusedVerifier.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const allowedVerifier = await telegramConformanceCases(externalFixture, (value) => value === externalFixture)
    assert.equal(allowedVerifier.fixture, externalFixture)

    const freezeClone = (value: unknown): unknown => {
      if (typeof value !== "object" || value === null) return value
      for (const child of Object.values(value as Record<string, unknown>)) freezeClone(child)
      return Object.freeze(value)
    }
    const frozenClone = freezeClone(structuredClone(fixture)) as SyntheticProviderFixture
    const frozenCloneFactoryRefusal = await bracketedRefusal(controlFake, undefined, controlExpected, "frozen clone from untrusted factory", () =>
      createFixture(() => frozenClone),
    )
    assert.equal(frozenCloneFactoryRefusal.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const frozenCloneCasesRefusal = await bracketedRefusal(controlFake, undefined, controlExpected, "frozen clone without local trust", () =>
      telegramConformanceCases(frozenClone),
    )
    assert.equal(frozenCloneCasesRefusal.code, "SYNTHETIC_FIXTURE_UNTRUSTED")

    const mutableSpread = { ...fixture }
    const mutableSpreadRefusal = await bracketedRefusal(controlFake, undefined, controlExpected, "mutable spread fixture", () =>
      createFixture(() => mutableSpread as SyntheticProviderFixture),
    )
    assert.equal(mutableSpreadRefusal.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const spreadCasesRefusal = await bracketedRefusal(controlFake, undefined, controlExpected, "mutable spread cases", () =>
      telegramConformanceCases(mutableSpread as SyntheticProviderFixture),
    )
    assert.equal(spreadCasesRefusal.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const strayUncertain = Object.freeze({
      ...fixture,
      uncertain: Object.freeze({ method: "commit_send" }),
    }) as unknown as SyntheticProviderFixture
    const strayUntrusted = await bracketedRefusal(controlFake, undefined, controlExpected, "stray uncertain without verifier", () =>
      createFixture(() => strayUncertain),
    )
    assert.equal(strayUntrusted.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const strayRefusal = await bracketedRefusal(controlFake, undefined, controlExpected, "stray uncertain fixture", () =>
      createFixture(() => strayUncertain, (value) => value === strayUncertain),
    )
    assert.equal(strayRefusal.code, "SYNTHETIC_FIXTURE_INVALID")
    const wrongKindFactory = await bracketedRefusal(controlFake, undefined, controlExpected, "wrong-kind factory", () =>
      createFixture(() => ({ kind: "wrong", plugin: "telegram" }) as unknown as SyntheticProviderFixture),
    )
    assert.equal(wrongKindFactory.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
