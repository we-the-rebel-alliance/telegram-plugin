/**
 * Programmatic fixture coverage for the real registered Telegram handlers over the existing fake port.
 *
 * The contract's generic synthetic host simulates HTTP fetch and MCP tools only. The bundled Telegram provider uses
 * MTProto directly, so the generic `runConformance` gate cannot yet drive it with `syntheticProviderFixture`; this
 * suite names that missing proof and exercises every action pair, `file_read` and the four feed cursors through the
 * real `register` and fake port instead. No connection, credential, sign-in or real provider call is made.
 */
import assert from "node:assert/strict"
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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
  CONFORMANCE_ANSWER_ASK,
  PERSONAL_GROUP,
  PERSONAL_PRIVATE,
  POSTED_SEND,
  WORK_GROUP,
  conformanceData,
  conformanceFake,
  expectedCaseRequests,
  expectedCursorRequests,
  expectedCursorResumeRequests,
  expectedStateAfter,
  initialWorkspaceFor,
  mutationAttemptsSince,
  prepareWorkingFolder,
  requestTraceSince,
  snapshotState,
  telegramConformanceCases,
  transitionMismatch,
  type ReadbackContext,
  type TelegramConformanceCase,
  type TelegramCursorCase,
} from "../support/conformance-fixture.ts"
import { createFixture } from "./synthetic-fixture.ts"
import { runtimeFor } from "../support/handlers.ts"
import { registered, type ChronologyEntry, type PermissionCheck, type Registered } from "../support/register.ts"

type Answer = Record<string, unknown>

function answerOf(value: unknown): Answer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Answer
}

function requirePlanId(value: unknown, label: string): string {
  assert.equal(typeof value, "string", `${label} is a string`)
  assert.ok(typeof value === "string" && value.length > 0, `${label} is nonempty`)
  return value
}

interface RawRefusal {
  readonly message: string
  readonly data?: Readonly<Record<string, unknown>>
  readonly name?: "Error" | "TypeError"
}

function rawRefusal(message: string, data?: Readonly<Record<string, unknown>>, name: "Error" | "TypeError" = "Error"): RawRefusal {
  return { message, name, ...(data === undefined ? {} : { data }) }
}

function assertRawRefusal(error: unknown, expected: RawRefusal, label: string): void {
  assert.ok(error instanceof Error, `${label} raw refusal is an Error`)
  const name = expected.name ?? "Error"
  assert.equal(error.name, name, `${label} raw refusal name`)
  assert.equal(Object.getPrototypeOf(error), name === "TypeError" ? TypeError.prototype : Error.prototype, `${label} raw refusal prototype`)
  const ownKeys = Reflect.ownKeys(error)
  assert.equal(ownKeys.every((key) => typeof key === "string"), true, `${label} raw refusal has no hidden symbol fields`)
  const actualKeys = (ownKeys as string[]).filter((key) => key !== "stack").sort()
  const expectedKeys = ["message", ...(expected.data === undefined ? [] : ["data"])].sort()
  assert.equal(mismatchOf(actualKeys, expectedKeys, `${label} raw refusal own fields`), undefined)
  const messageDescriptor = Object.getOwnPropertyDescriptor(error, "message")
  assert.ok(messageDescriptor !== undefined && "value" in messageDescriptor && messageDescriptor.enumerable === false, `${label} raw refusal message descriptor`)
  assert.equal(messageDescriptor?.value, expected.message, `${label} raw refusal exact message`)
  assert.ok(
    typeof error.stack === "string" && error.stack.startsWith(`${name}: ${expected.message}`),
    `${label} raw refusal stack starts with exact message`,
  )
  const dataDescriptor = Object.getOwnPropertyDescriptor(error, "data")
  if (expected.data === undefined) {
    assert.equal(dataDescriptor, undefined, `${label} raw refusal has no unexpected data field`)
  } else {
    assert.ok(dataDescriptor !== undefined && "value" in dataDescriptor, `${label} raw refusal data descriptor`)
    assert.equal(mismatchOf(dataDescriptor.value, expected.data, `${label} raw refusal exact data`), undefined)
  }
}

function rawErrorOf(error: unknown, expected: RawRefusal, label: string): { readonly code: string; readonly message: string } {
  assertRawRefusal(error, expected, label)
  const held = error as { readonly data?: { readonly code?: unknown }; readonly code?: unknown }
  const message = error instanceof Error ? error.message : ""
  const code = String(held.data?.code ?? held.code ?? /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1] ?? "")
  return { code, message }
}

const PERMISSION_DENIED_NEXT =
  "The person declined this change, or cannot be asked in this run. Do not ask again, do not try another tool for the same change, and do not look for another way. Tell the person it was not done."

function permissionDeniedRefusal(method: string): RawRefusal {
  return rawRefusal(
    `PERMISSION_DENIED: telegram.${method} was refused: Permission denied: telegram.${method}. Next step: ${PERMISSION_DENIED_NEXT}`,
    { code: "PERMISSION_DENIED", next: PERMISSION_DENIED_NEXT },
  )
}

function cursorInvalidRefusal(method: string): RawRefusal {
  return rawRefusal(
    `CURSOR_INVALID: the cursor was not issued by ${method} for this Telegram account, source and scope. Next step: Read again without a cursor, with since, to start again.`,
  )
}

const PLAN_INVALID_REFUSAL = rawRefusal(
  "PLAN_INVALID: commit_send commits a plan and takes only { planId }; the grant names the account. Next step: Remove account from the commit input.",
  { code: "PLAN_INVALID", next: "Remove account from the commit input." },
)

const FILE_ALREADY_FETCHED_REFUSAL = rawRefusal(
  "INPUT_INVALID: the file was already fetched to telegram-files/work-2100101-2-0-work-report.txt. Next step: Read it there, or move it away and fetch it again.",
  { code: "INPUT_INVALID", next: "Read it there, or move it away and fetch it again." },
)

const SAVED_OWNER_REFUSAL = rawRefusal(
  "INPUT_INVALID: no chat has the id 9990001. Next step: Run chats_list and pass a chat id from it.",
)

function fixtureInvalid(message: string): RawRefusal {
  return rawRefusal(`SYNTHETIC_FIXTURE_INVALID: ${message}`)
}

function fixtureUntrusted(message: string): RawRefusal {
  return rawRefusal(`SYNTHETIC_FIXTURE_UNTRUSTED: ${message}`)
}

function fixtureMismatch(label: string, actual: unknown, expected: unknown): RawRefusal {
  const mismatch = mismatchOf(actual, expected, label)
  assert.ok(mismatch !== undefined, `${label} must differ for the negative control`)
  return fixtureInvalid(mismatch)
}

async function refusal(
  action: () => Promise<unknown>,
  expected: RawRefusal,
  label: string,
): Promise<{ readonly code: string; readonly message: string }> {
  try {
    await action()
  } catch (error) {
    return rawErrorOf(error, expected, label)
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

function expectedPermissionEffect(method: string): "allow" | "ask" {
  const entry = manifest.methods[method as keyof typeof manifest.methods]
  assert.ok(entry !== undefined, `manifest has no method ${method}`)
  return entry.effect === "ask" ? "ask" : "allow"
}

/** Require every permission event in a chronology slice to name the exact method, resources, alias and decision. */
function assertPermissionChronology(
  plugin: Registered,
  marker: number,
  label: string,
  expectedAccount: string,
  expectedMethod?: string,
  expectedEffect?: "allow" | "ask",
  expectedDecision: "allow" | "deny" = "allow",
): void {
  const entries = plugin.chronology.slice(marker)
  const permissions = entries.filter(
    (entry): entry is Extract<ChronologyEntry, { readonly kind: "permission" }> => entry.kind === "permission",
  )
  if (expectedMethod !== undefined) {
    assert.equal(permissions.length, 1, `${label} has one permission event for ${expectedMethod}`)
    assert.equal(permissions[0]?.action, `telegram.${expectedMethod}`, `${label} permission method`)
  }
  for (const entry of permissions) {
    assert.ok(entry.action.startsWith("telegram."), `${label} permission action is a Telegram method: ${entry.action}`)
    const method = entry.action.slice("telegram.".length)
    const methodEntry = manifest.methods[method as keyof typeof manifest.methods]
    assert.ok(methodEntry !== undefined, `${label} permission names declared method ${entry.action}`)
    const matchingAccounts = ["work", "personal"].filter(
      (account) => mismatchOf([...entry.resources].sort(), expectedAskResources(method, account), `${label} resources`) === undefined,
    )
    assert.equal(
      matchingAccounts.length,
      1,
      `${label} permission ${entry.action} resources ${JSON.stringify(entry.resources)} match exactly one alias`,
    )
    assert.equal(matchingAccounts[0], expectedAccount, `${label} permission ${entry.action} alias is ${expectedAccount}`)
    const effect = expectedEffect ?? expectedPermissionEffect(method)
    assert.equal(entry.effect, effect, `${label} permission ${entry.action} evaluated effect`)
    if (effect === "ask") {
      assert.equal(entry.required || entry.ruleEffect === "ask", true, `${label} permission ${entry.action} ask came from a rule or required metadata`)
    }
    assert.equal(entry.decision, expectedDecision, `${label} permission ${entry.action} decision`)
    assert.equal(entry.allowed, expectedDecision === "allow", `${label} permission ${entry.action} allowed flag`)
  }
}

interface ExpectedProtectedPermission {
  readonly method: string
  readonly account: string
  readonly decision: "allow" | "deny"
}

/** Require every protected provider attempt in a chronology slice to have a fresh exact permission before it. */
function assertProtectedChronology(
  plugin: Registered,
  marker: number,
  label: string,
  expected?: ExpectedProtectedPermission,
): void {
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
    const permission = entries[permissionIndex] as Extract<ChronologyEntry, { readonly kind: "permission" }>
    assert.equal(permission.allowed, true, `${label} protected ${entry.method} permission is allowed`)
    assert.equal(
      permission.action === "telegram.file_read" || permission.action.startsWith("telegram.commit_"),
      true,
      `${label} protected ${entry.method} is covered by a file_read or commit permission`,
    )
    if (expected !== undefined) {
      assert.equal(entry.alias, expected.account, `${label} protected ${entry.method} alias`)
      assert.equal(permission.action, `telegram.${expected.method}`, `${label} protected ${entry.method} permission method`)
      assert.deepEqual(
        [...permission.resources].sort(),
        expectedAskResources(expected.method, expected.account),
        `${label} protected ${entry.method} permission resources for ${expected.account}`,
      )
      assert.equal(permission.effect, expectedPermissionEffect(expected.method), `${label} protected ${entry.method} evaluated effect`)
      assert.equal(permission.decision, expected.decision, `${label} protected ${entry.method} decision`)
      assert.equal(permission.allowed, expected.decision === "allow", `${label} protected ${entry.method} allowed flag`)
      if (expected.decision === "allow" && expectedPermissionEffect(expected.method) === "ask") {
        assert.equal(
          permission.required || permission.ruleEffect === "ask",
          true,
          `${label} protected ${entry.method} ask came from a rule or required metadata`,
        )
      }
    }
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
  expectedRefusal?: RawRefusal,
): Promise<{ readonly value?: unknown; readonly refusal?: { readonly code: string; readonly message: string } }> {
  const start = plugin.permissionChecks.length
  const chronologyStart = plugin.chronology.length
  let value: unknown
  let caught: unknown
  try {
    value = await invocation()
  } catch (error) {
    caught = error
  }
  let refused: { readonly code: string; readonly message: string } | undefined
  if (expectedDecision === "deny") {
    assert.ok(caught !== undefined, `${method} denied invocation refused`)
    refused = rawErrorOf(caught, expectedRefusal ?? permissionDeniedRefusal(method), `${method} denial`)
  } else if (expectedRefusal !== undefined) {
    assert.ok(caught !== undefined, `${method} expected refusal`)
    refused = rawErrorOf(caught, expectedRefusal, `${method} refusal`)
  } else if (caught !== undefined) {
    assert.fail(`${method} allowed invocation unexpectedly refused: ${caught instanceof Error ? caught.message : String(caught)}`)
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
  assertPermissionChronology(plugin, chronologyStart, `${method} invocation`, account, method, undefined, expectedDecision)
  assertProtectedChronology(plugin, chronologyStart, `${method} invocation`, { method, account, decision: expectedDecision })
  assert.deepEqual([...check.resources].sort(), expectedAskResources(method, account), `${method} ask resources`)
  assert.equal(check.effect, "ask", `${method} evaluated as an ask`)
  assert.equal(check.required || check.ruleEffect === "ask", true, `${method} ask came from a rule or required metadata`)
  assert.equal(check.decision, expectedDecision, `${method} fresh decision`)
  assert.equal(check.allowed, expectedDecision === "allow", `${method} fresh allowed flag`)
  if (expectedDecision === "deny") {
    assert.equal(refused?.code, "PERMISSION_DENIED", `${method} denial code`)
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
  expectedRefusal: RawRefusal,
  action: () => Promise<unknown>,
): Promise<{ readonly code: string; readonly message: string }> {
  stateMismatch(await snapshotState(fake, folder), expectedState, `${label} pre-refusal state`)
  const marker = fake.calls.length
  const refused = await refusal(action, expectedRefusal, label)
  const trace = requestTraceSince(fake, marker)
  assert.equal(mismatchOf(trace, [], `${label} complete request trace`), undefined)
  assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${label} mutation attempts`), undefined)
  stateMismatch(await snapshotState(fake, folder), expectedState, `${label} post-refusal state`)
  return refused
}

function expectedRequestsForAccount(
  requests: readonly { readonly method: string; readonly input?: unknown }[],
  account: string,
): ReadonlyArray<{ readonly method: string; readonly alias: string; readonly input?: unknown }> {
  return requests.map((request) => ({
    method: request.method,
    alias: account,
    ...(Object.hasOwn(request, "input") ? { input: request.input } : {}),
  }))
}

function assertRequestMethods(
  fake: FakeTelegram,
  marker: number,
  caseId: string,
  stage: "preview" | "approval" | "readback" | "repeated",
  account: string,
): ReadonlyArray<{ readonly method: string; readonly alias: string; readonly input?: unknown }> {
  const trace = requestTraceSince(fake, marker)
  const expected = expectedRequestsForAccount(expectedCaseRequests(caseId, stage), account)
  assert.equal(
    mismatchOf(trace, expected, `${caseId} ${stage} complete ordered requests`),
    undefined,
  )
  return trace
}

function assertCursorRequests(
  fake: FakeTelegram,
  marker: number,
  cursorId: string,
  stage: "pages" | "empty" | "arrival" | "resumed",
  pageIndex = 0,
): ReadonlyArray<{ readonly method: string; readonly alias: string; readonly input?: unknown }> {
  const trace = requestTraceSince(fake, marker)
  const requests = stage === "resumed" ? expectedCursorResumeRequests(cursorId) : expectedCursorRequests(cursorId, stage, pageIndex)
  const expected = expectedRequestsForAccount(requests, "work")
  assert.equal(
    mismatchOf(trace, expected, `${cursorId} ${stage} complete ordered requests`),
    undefined,
  )
  return trace
}

const READBACK_INVOCATION_METHODS: Readonly<Record<string, readonly string[]>> = {
  send: ["chat_read"],
  reply: ["chat_read"],
  edit: ["chat_read"],
  delete: ["chat_read"],
  mark_read: ["chats_list"],
  draft: ["chat_read"],
  note: ["chat_read"],
  react: ["chat_read"],
  schedule: ["scheduled_list"],
  schedule_cancel: ["scheduled_list"],
  poll: ["poll_read"],
  invite: ["chat_read"],
  forward: ["chat_read", "chat_read", "file_read", "file_read"],
  pin: ["chat_read"],
  unpin: ["chat_read"],
  archive: ["chats_snapshot", "chat_read"],
  poll_close: ["poll_read"],
  file_export: [],
  file_read: [],
  send_files: ["chat_read", "file_read"],
}

const READ_METHOD_PROVIDER_CALLS: Readonly<Record<string, readonly string[]>> = {
  chat_read: ["chat", "history"],
  chats_list: ["chats"],
  scheduled_list: ["chat", "user", "scheduled"],
  poll_read: ["chat", "message", "poll"],
  chats_snapshot: ["chats"],
  file_read: ["chat", "message", "message", "download"],
}

/** Require the exact ordered permission and provider segment for every readback invocation. */
function assertReadbackChronology(plugin: Registered, marker: number, caseId: string, account: string): void {
  const methods = READBACK_INVOCATION_METHODS[caseId]
  assert.ok(methods !== undefined, `no readback invocations for ${caseId}`)
  const expected = methods.flatMap((method) => {
    const calls = READ_METHOD_PROVIDER_CALLS[method]
    assert.ok(calls !== undefined, `no provider calls for ${method}`)
    return [`permission:telegram.${method}`, ...calls.map((call) => `provider:${call}:${account}`)]
  })
  const actual = plugin.chronology
    .slice(marker)
    .map((entry) => (entry.kind === "permission" ? `permission:${entry.action}` : `provider:${entry.method}:${entry.alias}`))
  assert.equal(
    mismatchOf(actual, expected, `${caseId} readback ordered permission and request chronology`),
    undefined,
  )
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
  options: { readonly mentioned: boolean; readonly out: boolean; readonly senderId: string; readonly senderName?: string },
): SourceEvent {
  const colon = externalId.lastIndexOf(":")
  const chatId = externalId.slice(0, colon)
  const messageId = Number(externalId.slice(colon + 1))
  const senderName = options.senderName ?? (options.senderId === "1000002" ? "Bo Example" : "Priya Example")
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
  const initialWorkspace = caseItem.useFolder ? initialWorkspaceFor(caseItem.id) : undefined
  const caseInitialState = initialWorkspace === undefined
    ? initialState
    : { ...initialState, folderMode: initialWorkspace.folderMode, files: initialWorkspace.files }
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
      stateMismatch(await snapshotState(fake, location.folder), caseInitialState, `${caseItem.id} initial state`)

      let marker = fake.calls.length
      const previewChronology = plugin.chronology.length
      const preview = answerOf(await plugin.call(caseItem.plan, caseItem.planInput))
      assertPermissionChronology(plugin, previewChronology, `${caseItem.id} preview`, caseItem.account, caseItem.plan)
      assertProtectedChronology(plugin, previewChronology, `${caseItem.id} preview`, {
        method: caseItem.plan,
        account: caseItem.account,
        decision: "allow",
      })
      assertRequestMethods(fake, marker, caseItem.id, "preview", caseItem.account)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} preview mutation attempts`), undefined)
      stateMismatch(await snapshotState(fake, location.folder), caseInitialState, `${caseItem.id} preview state`)
      assert.equal(preview["method"], caseItem.commit, `${caseItem.id} preview method`)
      planId = requirePlanId(preview["planId"], `${caseItem.id} planId`)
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
      stateMismatch(await snapshotState(fake, location.folder), caseInitialState, `${caseItem.id} decline state`)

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
      const expectedApproved = expectedStateAfter(caseInitialState, caseItem.id)
      stateMismatch(await snapshotState(fake, location.folder), expectedApproved, `${caseItem.id} approval state`)
      assert.equal(transitionMismatch(caseInitialState, expectedApproved, caseItem.effect.state), undefined, `${caseItem.id} fixture transition`)

      marker = fake.calls.length
      const readbackChronology = plugin.chronology.length
      const readbackContext: ReadbackContext = { plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) }
      const readback = await caseItem.readback(readbackContext)
      assertPermissionChronology(plugin, readbackChronology, `${caseItem.id} readback`, caseItem.account)
      assertReadbackChronology(plugin, readbackChronology, caseItem.id, caseItem.account)
      assertProtectedChronology(plugin, readbackChronology, `${caseItem.id} readback`, {
        method: "file_read",
        account: caseItem.account,
        decision: "allow",
      })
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
      const expectedAfterReadback = expectedStateAfter(caseInitialState, caseItem.id, { afterReadback: true })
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
      const replayChronology = plugin.chronology.length
      const replay = answerOf(await plugin.rpc(caseItem.commit as string, { planId }))
      assertPermissionChronology(plugin, replayChronology, `${caseItem.id} replay`, caseItem.account, caseItem.commit, "allow")
      assert.equal(mismatchOf(requestTraceSince(fake, marker), [], `${caseItem.id} replay complete request trace`), undefined)
      assert.equal(mismatchOf(replay, committed, `${caseItem.id} restart replay result`), undefined)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${caseItem.id} replay mutation attempts`), undefined)
      stateMismatch(
        await snapshotState(fake, location.folder),
        expectedStateAfter(caseInitialState, caseItem.id, { afterReadback: true }),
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
  const initialWorkspace = caseItem.useFolder ? initialWorkspaceFor(caseItem.id) : undefined
  const caseInitialState = initialWorkspace === undefined
    ? initialState
    : { ...initialState, folderMode: initialWorkspace.folderMode, files: initialWorkspace.files }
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
      stateMismatch(await snapshotState(fake, location.folder), caseInitialState, "file_read initial state")
      const marker = fake.calls.length
      const denied = await freshAsk(plugin, "file_read", caseItem.account, "deny", () => plugin.rpc("file_read", caseItem.planInput))
      assert.equal(denied.refusal?.code, "PERMISSION_DENIED")
      assert.equal(mismatchOf(requestTraceSince(fake, marker), [], "file_read decline complete request trace"), undefined)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], "file_read decline mutation attempts"), undefined)
      stateMismatch(await snapshotState(fake, location.folder), caseInitialState, "file_read decline state")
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
      const expectedAfter = expectedStateAfter(caseInitialState, "file_read")
      stateMismatch(await snapshotState(fake, location.folder), expectedAfter, "file_read approval state")
      assert.equal(transitionMismatch(caseInitialState, expectedAfter, caseItem.effect.state), undefined, "file_read fixture transition")
      const readbackMarker = fake.calls.length
      const readbackChronology = plugin.chronology.length
      const readback = await caseItem.readback({ plugin, fake, ...(location.folder === undefined ? {} : { folder: location.folder }) })
      assertPermissionChronology(plugin, readbackChronology, "file_read readback", caseItem.account)
      assertProtectedChronology(plugin, readbackChronology, "file_read readback", {
        method: "file_read",
        account: caseItem.account,
        decision: "allow",
      })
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
      const repeated = await freshAsk(
        plugin,
        "file_read",
        caseItem.account,
        "allow",
        () => plugin.rpc("file_read", caseItem.planInput),
        FILE_ALREADY_FETCHED_REFUSAL,
      )
      assert.equal(repeated.refusal?.code, "INPUT_INVALID")
      assert.match(repeated.refusal?.message ?? "", /already fetched/)
      assertRequestMethods(fake, marker, "file_read", "repeated", caseItem.account)
      const attempts = mutationAttemptsSince(fake, marker)
      assert.equal(mismatchOf(attempts, [caseItem.expectedProvider], "file_read repeated attempt"), undefined)
      stateMismatch(
        await snapshotState(fake, location.folder),
        expectedStateAfter(caseInitialState, "file_read"),
        "file_read repeated call state",
      )
    } finally {
      await plugin.dispose()
    }
  } finally {
    rmSync(location.root, { recursive: true, force: true })
  }
}

test("raw refusal assertions reject altered denial messages and unexpected data before projection", () => {
  const denialRefusals = [
    ...Object.entries(manifest.methods)
      .filter(([, entry]) => entry.effect === "ask")
      .map(([method]) => permissionDeniedRefusal(method)),
    FILE_ALREADY_FETCHED_REFUSAL,
  ]
  assert.equal(denialRefusals.length, 20)
  for (const expected of denialRefusals) {
    const altered = Object.assign(new Error(`${expected.message} altered`), {
      data: structuredClone(expected.data),
    })
    assert.throws(() => rawErrorOf(altered, expected, "altered denial"), /raw refusal/)
  }
  const first = denialRefusals[0] as RawRefusal
  const good = Object.assign(new Error(first.message), { data: structuredClone(first.data) })
  assert.deepEqual(rawErrorOf(good, first, "exact denial"), { code: "PERMISSION_DENIED", message: first.message })
  const unexpectedData = Object.assign(new Error(SAVED_OWNER_REFUSAL.message), { data: { code: "INPUT_INVALID" } })
  assert.throws(() => rawErrorOf(unexpectedData, SAVED_OWNER_REFUSAL, "unexpected data"), /raw refusal/)
  const extraOwnField = Object.assign(new Error(SAVED_OWNER_REFUSAL.message), { unexpected: true })
  assert.throws(() => rawErrorOf(extraOwnField, SAVED_OWNER_REFUSAL, "unexpected own field"), /raw refusal/)
  const alteredData = Object.assign(new Error(first.message), {
    data: { ...(first.data as Record<string, unknown>), code: "OTHER" },
  })
  assert.throws(() => rawErrorOf(alteredData, first, "altered data"), /raw refusal/)
  let getterRead = false
  const beforeProjection = new Error("altered denial message")
  Object.defineProperty(beforeProjection, "data", {
    enumerable: true,
    configurable: true,
    get() {
      getterRead = true
      return { code: "PERMISSION_DENIED", next: PERMISSION_DENIED_NEXT }
    },
  })
  assert.throws(() => rawErrorOf(beforeProjection, first, "before extraction"), /raw refusal/)
  assert.equal(getterRead, false, "raw refusal check rejects before any projection reads data")
  for (const badPlanId of [[], ["plan"], "", null, undefined, 123]) {
    assert.throws(() => requirePlanId(badPlanId, "planId negative"), /planId negative/)
  }
  assert.equal(requirePlanId("plan_ok", "planId positive"), "plan_ok")
})

test("fake port preserves whole positional argument lists and exposes four-send extra positional nulls", async () => {
  const sends: ReadonlyArray<{
    readonly method: "send" | "sendFiles"
    readonly alias: string
    readonly input: Readonly<Record<string, unknown>>
  }> = [
    { method: "send", alias: "work", input: { chat: WORK_GROUP, text: POSTED_SEND } },
    { method: "send", alias: "personal", input: { chat: PERSONAL_GROUP, text: POSTED_SEND } },
    { method: "send", alias: "work", input: { chat: "1000002", text: POSTED_SEND } },
    {
      method: "sendFiles",
      alias: "personal",
      input: { chat: PERSONAL_PRIVATE, caption: "files", files: [{ name: "x.txt", bytes: new Uint8Array([1]) }] },
    },
  ]
  for (const sendCase of sends) {
    const fake = conformanceFake()
    const marker = fake.calls.length
    const method = fake[sendCase.method] as unknown as (...args: unknown[]) => Promise<unknown>
    await method(sendCase.alias, sendCase.input, undefined, null)
    const call = fake.calls[marker]
    assert.ok(call !== undefined)
    assert.equal(call.method, sendCase.method)
    assert.equal(call.args.length, 4)
    assert.equal(call.args[0], sendCase.alias)
    assert.deepEqual(call.args[1], sendCase.input)
    assert.equal(call.args[2], undefined)
    assert.equal(call.args[3], null)
    assert.deepEqual(call.extraArguments, [null])
    const trace = requestTraceSince(fake, marker)
    assert.equal(trace.length, 1)
    assert.deepEqual(trace[0]?.extraArguments, [null])
    const expectedNormal = expectedRequestsForAccount(
      [{ method: sendCase.method, input: sendCase.input }],
      sendCase.alias,
    )
    assert.notEqual(mismatchOf(trace, expectedNormal, `${sendCase.method} extra positional argument trace`), undefined)
    assert.notEqual(
      mismatchOf(mutationAttemptsSince(fake, marker), [], `${sendCase.method} extra positional argument attempts`),
      undefined,
    )
  }
})

test("the public syntheticProviderFixture factory covers the 18 pairs, file_read and four distinct cursors", async () => {
  let factoryCalls = 0
  let factoryArgs = 0
  const injectedFactory = ((...args: unknown[]) => {
    factoryCalls += 1
    factoryArgs = args.length
    return syntheticProviderFixture(args[0] as Parameters<typeof syntheticProviderFixture>[0])
  }) as typeof syntheticProviderFixture
  const fixture = await createFixture(injectedFactory, isTrustedSyntheticFixture)
  assert.equal(factoryCalls, 1)
  assert.equal(factoryArgs, 1)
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

test("matching factory caller observes retained adapters, callbacks and hidden substitutions on a foreign graph", async () => {
  const contractDist = fileURLToPath(new URL("../../node_modules/@we-the-rebel-alliance/plugin-contract/dist", import.meta.url))
  const repoModules = fileURLToPath(new URL("../../node_modules", import.meta.url))
  const root = mkdtempSync(join(tmpdir(), "tg-contract-observer-"))
  try {
    symlinkSync(repoModules, join(root, "node_modules"), "dir")
    cpSync(contractDist, join(root, "kit"), { recursive: true })
    const chunks = join(root, "kit", "chunks")
    const entries = readdirSync(chunks)
      .filter((name) => name.endsWith(".js"))
      .map((name) => join(chunks, name))
      .filter((file) => readFileSync(file, "utf8").includes("function serializeSyntheticFixture("))
    assert.equal(entries.length, 1, "one chunk defines serializeSyntheticFixture")
    appendFileSync(
      entries[0] as string,
      "\nexport { serializeSyntheticFixture as observeRealFixture }\nexport function mutateObservedRealFixture(fixture, change) { const spec = trusted.get(fixture); if (spec === undefined) throw new Error('SYNTHETIC_FIXTURE_UNTRUSTED: observed fixture is untrusted'); change(spec); }\n",
    )
    const foreign = (await import(pathToFileURL(join(root, "kit", "conformance.js")).href)) as {
      readonly syntheticProviderFixture: typeof syntheticProviderFixture
      readonly isTrustedSyntheticFixture: (value: unknown) => boolean
    }
    const observer = (await import(pathToFileURL(entries[0] as string).href)) as {
      readonly observeRealFixture: (fixture: unknown) => {
        readonly serialized: Record<string, unknown>
        readonly adapters: { readonly answerAsk?: unknown; readonly fetch?: unknown; readonly mcpCall?: unknown }
      }
      readonly mutateObservedRealFixture: (fixture: unknown, change: (spec: Record<string, unknown>) => void) => void
    }
    const reference = structuredClone(await createFixture()) as unknown as Record<string, unknown>
    const referenceFields = { ...reference }
    delete referenceFields["kind"]
    let calls = 0
    let received: unknown[] = []
    const injectedForeign = ((...args: unknown[]) => {
      calls += 1
      received = [...args]
      return foreign.syntheticProviderFixture(args[0] as Parameters<typeof syntheticProviderFixture>[0])
    }) as typeof syntheticProviderFixture
    const fixture = await createFixture(injectedForeign)
    assert.equal(calls, 1, "foreign factory is called once")
    assert.equal(received.length, 1, "foreign factory receives the spec as its sole argument")
    assert.equal(Object.isFrozen(received[0]), true, "foreign factory receives a frozen spec")
    assert.equal((received[0] as Record<string, unknown>)["answerAsk"], CONFORMANCE_ANSWER_ASK)
    assert.equal(foreign.isTrustedSyntheticFixture(fixture), true)
    assert.equal(isTrustedSyntheticFixture(fixture), false)
    const validAsk = { action: "telegram.commit_send", resources: ["work:account.read", "work:messages.send"], probe: "approval" }

    const verifyObservedBoundary = (
      candidate: SyntheticProviderFixture,
      observed: ReturnType<typeof observer.observeRealFixture>,
      label: string,
    ): void => {
      const { mcpTools, hasMcp, hasFetch, hasAnswerAsk, hasMcpCall, ...fields } = observed.serialized
      assert.equal(mismatchOf(fields, referenceFields, `${label} serialized public fields`), undefined)
      assert.deepEqual(mcpTools, [], `${label} no MCP tool declarations`)
      assert.equal(hasMcp, false, `${label} no MCP adapter`)
      assert.equal(hasFetch, false, `${label} no fetch adapter`)
      assert.equal(hasAnswerAsk, true, `${label} answerAsk adapter retained`)
      assert.equal(hasMcpCall, false, `${label} no MCP call adapter`)
      assert.equal(observed.adapters.answerAsk, CONFORMANCE_ANSWER_ASK, `${label} answerAsk identity`)
      assert.equal(observed.adapters.fetch, undefined, `${label} fetch identity absent`)
      assert.equal(observed.adapters.mcpCall, undefined, `${label} MCP call identity absent`)
      assert.equal(
        (observed.adapters.answerAsk as (ask: unknown) => unknown)(validAsk),
        "approve",
        `${label} answerAsk callback result`,
      )
      assert.equal(candidate.plugin, "telegram", `${label} public ownership`)
      assert.equal(observed.serialized["plugin"], candidate.plugin, `${label} serialized ownership`)
      assert.equal(Object.hasOwn(observed.serialized, "uncertain"), false, `${label} no uncertainty declaration`)
    }

    const positive = observer.observeRealFixture(fixture)
    verifyObservedBoundary(fixture, positive, "foreign fixture")
    const askCallbacks: ReadonlyArray<readonly [string, (ask: unknown) => unknown]> = [
      ["local", CONFORMANCE_ANSWER_ASK],
      ["observed foreign adapter", positive.adapters.answerAsk as (ask: unknown) => unknown],
    ]
    for (const [label, answer] of askCallbacks) {
      for (const method of Object.keys(manifest.methods)) {
        const entry = manifest.methods[method as keyof typeof manifest.methods] as
          | { readonly effect?: string; readonly operations?: readonly string[] }
          | undefined
        if (entry?.effect !== "ask") continue
        for (const account of ["work", "personal"]) {
          const operations: readonly string[] = entry.operations ?? []
          const resources: readonly string[] =
            operations.length === 0
              ? [`${account}:*`]
              : operations.map((operation: string) => `${account}:${operation}`)
          for (const probe of ["normal", "approval", "repeat", "uncertain", "refusal"]) {
            assert.equal(
              answer({ action: `telegram.${method}`, resources, probe }),
              probe === "refusal" ? "deny" : "approve",
              `${label} exact supported ask ${method} ${account} ${probe}`,
            )
          }
        }
      }
      const invalidAsks: readonly unknown[] = [
        undefined,
        null,
        [],
        {},
        {},
        { action: "telegram.commit_send", resources: ["work:account.read", "work:messages.send"] },
        { action: "foreign.commit_send", resources: ["work:account.read", "work:messages.send"], probe: "approval" },
        { action: "telegram.unknown_method", resources: ["work:account.read", "work:messages.send"], probe: "approval" },
        { action: "telegram.events_list", resources: ["work:account.read", "work:chats.list", "work:folders.list", "work:messages.read"], probe: "approval" },
        { action: "telegram.commit_send", resources: ["work:account.read", "work:messages.send"], probe: "unknown" },
        { action: "telegram.commit_send", resources: null, probe: "approval" },
        { action: "telegram.commit_send", resources: "work:account.read", probe: "approval" },
        { action: "telegram.commit_send", resources: ["foreign:account.read", "foreign:messages.send"], probe: "approval" },
        { action: "telegram.commit_send", resources: ["work:account.read", "work:messages.send", "work:extra"], probe: "approval" },
        { action: "telegram.commit_send", resources: ["work:messages.send", "work:account.read"], probe: "approval" },
        { action: "telegram.commit_send", resources: ["work:account.read", "work:messages.send"], probe: "approval", extra: true },
        (() => {
          const decorated = { action: "telegram.commit_send", resources: ["work:account.read", "work:messages.send"], probe: "approval" }
          Object.defineProperty(decorated, Symbol("extra"), { value: true })
          return decorated
        })(),
        (() => {
          const sparse: string[] = []
          sparse.length = 2
          sparse[0] = "work:account.read"
          return { action: "telegram.commit_send", resources: sparse, probe: "approval" }
        })(),
        (() => {
          const decorated = ["work:account.read", "work:messages.send"]
          Object.defineProperty(decorated, "extra", { value: "unexpected", enumerable: true })
          return { action: "telegram.commit_send", resources: decorated, probe: "approval" }
        })(),
      ]
      for (const ask of invalidAsks) {
        assert.equal(answer(ask), "deny", `${label} malformed or foreign ask is denied`)
      }
    }

    const hiddenSubstitutions: ReadonlyArray<readonly [string, (spec: Record<string, unknown>) => void]> = [
      [
        "answerAsk callback",
        (spec) => {
          spec["answerAsk"] = () => "deny"
        },
      ],
      [
        "fetch callback",
        (spec) => {
          spec["fetch"] = () => ({ status: 200, body: {} })
        },
      ],
      [
        "MCP tool declaration",
        (spec) => {
          spec["mcp"] = { tools: [{ name: "unexpected_tool", mutating: true }], call: () => null }
        },
      ],
      [
        "uncertainty declaration",
        (spec) => {
          spec["uncertain"] = { method: "unexpected_method" }
        },
      ],
      [
        "ownership",
        (spec) => {
          spec["plugin"] = "wrong-fixture-owner"
        },
      ],
    ]
    for (const [label, change] of hiddenSubstitutions) {
      let passedSpec: Record<string, unknown> | undefined
      const mutatedFactory = ((...args: unknown[]) => {
        const spec = args[0] as Record<string, unknown>
        passedSpec = spec
        const result = foreign.syntheticProviderFixture(spec as unknown as Parameters<typeof syntheticProviderFixture>[0])
        observer.mutateObservedRealFixture(result, change)
        return result
      }) as typeof syntheticProviderFixture
      const substituted = await createFixture(mutatedFactory)
      assert.equal(passedSpec?.["plugin"], "telegram", `${label} original spec plugin stays intact`)
      assert.equal(passedSpec?.["answerAsk"], CONFORMANCE_ANSWER_ASK, `${label} original spec callback stays intact`)
      assert.equal(passedSpec?.["fetch"], undefined, `${label} original spec fetch stays intact`)
      assert.equal(passedSpec?.["mcp"], undefined, `${label} original spec MCP stays intact`)
      assert.equal(passedSpec?.["uncertain"], undefined, `${label} original spec uncertainty stays intact`)
      const substitutedObservation = observer.observeRealFixture(substituted)
      let detected = false
      try {
        verifyObservedBoundary(substituted, substitutedObservation, `${label} substituted`)
      } catch {
        detected = true
      }
      assert.equal(detected, true, `${label} substitution is detected by the matching caller`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("answerAsk rejects a sparse resources array", () => {
  const sparse: string[] = []
  sparse.length = 2
  sparse[0] = "work:account.read"
  assert.equal(
    CONFORMANCE_ANSWER_ASK({ action: "telegram.commit_send", resources: sparse, probe: "approval" }),
    "deny",
  )
})

test("answerAsk rejects a decorated resources array", () => {
  const decorated = ["work:account.read", "work:messages.send"] as string[] & { readonly extra?: string }
  Object.defineProperty(decorated, "extra", { value: "unexpected", enumerable: true })
  assert.equal(
    CONFORMANCE_ANSWER_ASK({ action: "telegram.commit_send", resources: decorated, probe: "approval" }),
    "deny",
  )
  const prototypeDecorated = ["work:account.read", "work:messages.send"]
  Object.setPrototypeOf(prototypeDecorated, { inherited: true })
  assert.equal(
    CONFORMANCE_ANSWER_ASK({ action: "telegram.commit_send", resources: prototypeDecorated, probe: "approval" }),
    "deny",
  )
})

test("snapshotState covers the entire workspace including source upload, surprise files, directories and modes", async () => {
  const root = mkdtempSync(join(tmpdir(), "tg-workspace-snapshot-"))
  try {
    const folder = join(root, "working")
    prepareWorkingFolder("send_files", folder)
    const fake = conformanceFake()
    const initial = await snapshotState(fake, folder)
    assert.equal(
      mismatchOf(
        { folderMode: initial["folderMode"], files: initial["files"] },
        initialWorkspaceFor("send_files"),
        "initial workspace",
      ),
      undefined,
    )
    writeFileSync(join(folder, "surprise.txt"), "surprise", { mode: 0o640 })
    chmodSync(join(folder, "surprise.txt"), 0o640)
    mkdirSync(join(folder, "surprise-dir"), { mode: 0o750 })
    chmodSync(join(folder, "surprise-dir"), 0o750)
    writeFileSync(join(folder, "surprise-dir", "nested.txt"), "nested", { mode: 0o600 })
    chmodSync(join(folder, "surprise-dir", "nested.txt"), 0o600)
    chmodSync(join(folder, "conformance-send.txt"), 0o600)
    chmodSync(folder, 0o700)
    const changed = await snapshotState(fake, folder)
    assert.equal(changed["folderMode"], 0o700)
    const entries = answerOf(changed["files"])
    assert.deepEqual(entries["surprise.txt"], {
      type: "file",
      bytes: 8,
      text: "surprise",
      base64: Buffer.from("surprise").toString("base64"),
      mode: 0o640,
    })
    assert.deepEqual(entries["surprise-dir"], { type: "directory", mode: 0o750 })
    assert.deepEqual(entries["surprise-dir/nested.txt"], {
      type: "file",
      bytes: 6,
      text: "nested",
      base64: Buffer.from("nested").toString("base64"),
      mode: 0o600,
    })
    assert.equal(answerOf(entries["conformance-send.txt"])["mode"], 0o600)
    assert.notEqual(mismatchOf(changed, initial, "surprise workspace state"), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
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
          const chronologyMarker = plugin.chronology.length
          const input = cursor === undefined ? cursorCase.input : { ...cursorCase.input, cursor }
          const page = answerOf(await plugin.call(cursorCase.method, input))
          assertPermissionChronology(plugin, chronologyMarker, `${cursorCase.method} page ${pages}`, "work", cursorCase.method)
          assertProtectedChronology(plugin, chronologyMarker, `${cursorCase.method} page ${pages}`)
          assertCursorRequests(fake, marker, cursorCase.id, "pages", pages - 1)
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
        const chronologyMarker = emptyPlugin.chronology.length
        const emptyPage = answerOf(await emptyPlugin.call(cursorCase.method, { ...cursorCase.input, cursor: finalCursor }))
        assertPermissionChronology(emptyPlugin, chronologyMarker, `${cursorCase.method} empty continuation`, "work", cursorCase.method)
        assertProtectedChronology(emptyPlugin, chronologyMarker, `${cursorCase.method} empty continuation`)
        assertCursorRequests(fake, marker, cursorCase.id, "empty")
        const { cursor: _emptyCursor, ...emptyAnswer } = emptyPage
        assert.equal(
          mismatchOf(emptyAnswer, expectedCursorPage(cursorCase, [], false), `${cursorCase.method} empty continuation complete answer`),
          undefined,
        )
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
        const chronologyMarker = arrivalPlugin.chronology.length
        const arrivalPage = answerOf(await arrivalPlugin.call(cursorCase.method, { ...cursorCase.input, cursor: emptyCursor }))
        assertPermissionChronology(arrivalPlugin, chronologyMarker, `${cursorCase.method} new-event continuation`, "work", cursorCase.method)
        assertProtectedChronology(arrivalPlugin, chronologyMarker, `${cursorCase.method} new-event continuation`)
        assertCursorRequests(fake, marker, cursorCase.id, "arrival")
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

      const resumePlugin = await openPlugin(fake, { journalPath: join(root, "resumed.sqlite"), access: "all" })
      try {
        const marker = fake.calls.length
        const chronologyMarker = resumePlugin.chronology.length
        const resumePage = answerOf(await resumePlugin.call(cursorCase.method, { ...cursorCase.input, cursor: cursorAfterNew }))
        assertPermissionChronology(resumePlugin, chronologyMarker, `${cursorCase.method} resumed after arrival`, "work", cursorCase.method)
        assertProtectedChronology(resumePlugin, chronologyMarker, `${cursorCase.method} resumed after arrival`)
        assertCursorRequests(fake, marker, cursorCase.id, "resumed")
        const { cursor: resumedCursor, ...resumeAnswer } = resumePage
        assert.equal(
          mismatchOf(resumeAnswer, expectedCursorPage(cursorCase, [], false), `${cursorCase.method} resumed complete answer`),
          undefined,
        )
        const terminalCursor = requireCursor(resumedCursor, `${cursorCase.method} resumed terminal cursor`)
        assert.equal(terminalCursor, cursorAfterNew, `${cursorCase.method} resumed keeps the exact terminal cursor`)
        assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${cursorCase.method} resumed attempts`), undefined)
        stateMismatch(await snapshotState(fake), expectedStateAfterArrival, `${cursorCase.method} resumed state`)
      } finally {
        await resumePlugin.dispose()
      }

      const control = await openPlugin(fake, { journalPath: join(root, "control.sqlite"), access: "all" })
      try {
        const wrongAlias = await bracketedRefusal(
          fake,
          undefined,
          expectedStateAfterArrival,
          `${cursorCase.method} same source other alias`,
          cursorInvalidRefusal(cursorCase.method),
          () => control.call(cursorCase.method, { ...cursorCase.input, account: "personal", cursor: cursorAfterNew }),
        )
        assert.equal(wrongAlias.code, "CURSOR_INVALID", `${cursorCase.method} refuses another alias`)
        const wrongMethod = cursorCase.method === "events_list" ? "direct_list" : "events_list"
        const wrongMethodInput =
          wrongMethod === "events_list"
            ? { account: "work", scope: { chats: ["-1000000800000001"] }, cursor: cursorAfterNew, limit: 1 }
            : { account: "work", cursor: cursorAfterNew, limit: 1 }
        const wrong = await bracketedRefusal(
          fake,
          undefined,
          expectedStateAfterArrival,
          `${cursorCase.method} other source`,
          cursorInvalidRefusal(wrongMethod),
          () => control.call(wrongMethod, wrongMethodInput),
        )
        assert.equal(wrong.code, "CURSOR_INVALID", `${cursorCase.method} cursor refuses another method`)
        if (cursorCase.method === "events_list") {
          const wrongScope = await bracketedRefusal(
            fake,
            undefined,
            expectedStateAfterArrival,
            `${cursorCase.method} same source other scope`,
            cursorInvalidRefusal("events_list"),
            () => control.call("events_list", { account: "work", scope: { chats: ["-1000000800000001"] }, cursor: cursorAfterNew, limit: 1 }),
          )
          assert.equal(wrongScope.code, "CURSOR_INVALID", "events cursor refuses another scope")
        }
        const tampered = await bracketedRefusal(
          fake,
          undefined,
          expectedStateAfterArrival,
          `${cursorCase.method} tampered cursor`,
          cursorInvalidRefusal(cursorCase.method),
          () => control.call(cursorCase.method, { ...cursorCase.input, cursor: `${cursorAfterNew.slice(0, -2)}xx` }),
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

async function expectOwnerSubstitutionRuntimeGap(cursorMethod: TelegramCursorCase["method"]): Promise<void> {
  const fixture = await createFixture()
  const accepted = await telegramConformanceCases(fixture)
  const cursorCase = accepted.cursors.find((entry) => entry.method === cursorMethod)
  assert.ok(cursorCase !== undefined, `cursor case ${cursorMethod}`)
  const replacementUser = { id: "9990001", name: "Replacement Owner" }
  const replacementOwner = { id: "telegram:9990001", label: "Replacement Owner" }
  const oldOwner = { id: "telegram:1000002", label: "Bo Example" }
  const replacementSavedTrace = expectedRequestsForAccount(
    [
      { method: "user" },
      { method: "watch" },
      { method: "newer", input: { chat: "9990001", limit: 2, afterId: 1 } },
    ],
    "work",
  )
  const plainSavedRefusalTrace = expectedRequestsForAccount(
    [
      { method: "user" },
      { method: "watch" },
      { method: "newer", input: { chat: "9990001", limit: 2, afterId: 1 } },
    ],
    "work",
  )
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
        const expectedPlainState = await snapshotState(plain)
        const plainUserCalls: Array<readonly unknown[]> = []
        let plainSwitched = false
        const plainProvider = {
          ...plain,
          async user(...args: unknown[]) {
            plainUserCalls.push([...args])
            const answered = (await Reflect.apply(plain.user, plain, args)) as Awaited<ReturnType<FakeTelegram["user"]>>
            return args[0] === "work" && plainSwitched ? replacementUser : answered
          },
        }
        const first = await registered(runtimeFor(undefined, { provider: plainProvider, now: () => CONFORMANCE_NOW_MS }), {
          journalPath: join(plainRoot, "first.sqlite"),
          access: "all",
        })
        let firstCursor = ""
        try {
          stateMismatch(await snapshotState(plain), expectedPlainState, "plain saved initial state")
          const marker = plain.calls.length
          const chronologyMarker = first.chronology.length
          const page = answerOf(await first.call("saved_list", cursorCase.input))
          assertPermissionChronology(first, chronologyMarker, "plain saved first page", "work", "saved_list")
          assertProtectedChronology(first, chronologyMarker, "plain saved first page")
          const expectedTrace = expectedRequestsForAccount(expectedCursorRequests("saved", "pages", 0), "work")
          assert.equal(mismatchOf(requestTraceSince(plain, marker), expectedTrace, "plain saved first page requests"), undefined)
          assert.equal(mismatchOf(mutationAttemptsSince(plain, marker), [], "plain saved first page attempts"), undefined)
          const { cursor: rawCursor, ...pageAnswer } = page
          const expectedPage = expectedCursorPage(
            cursorCase,
            [expectedCursorEvent(cursorCase, "1000002:1", "Saved cursor one.", { mentioned: false, out: true, senderId: "1000002" })],
            true,
          )
          assert.equal(mismatchOf(pageAnswer, expectedPage, "plain saved first page complete response"), undefined)
          firstCursor = requireCursor(rawCursor, "saved owner first cursor")
          stateMismatch(await snapshotState(plain), expectedPlainState, "plain saved first page state")
        } finally {
          await first.dispose()
        }
        plainSwitched = true
        const second = await registered(runtimeFor(undefined, { provider: plainProvider, now: () => CONFORMANCE_NOW_MS }), {
          journalPath: join(plainRoot, "second.sqlite"),
          access: "all",
        })
        try {
          stateMismatch(await snapshotState(plain), expectedPlainState, "plain saved pre-refusal complete state")
          const marker = plain.calls.length
          const chronologyMarker = second.chronology.length
          const failed = await refusal(
            () => second.call("saved_list", { ...cursorCase.input, cursor: firstCursor }),
            SAVED_OWNER_REFUSAL,
            "plain saved refusal",
          )
          assert.equal(failed.code, "INPUT_INVALID", "saved_list without a replacement chat fails on the new saved chat id")
          assertPermissionChronology(second, chronologyMarker, "plain saved refusal", "work", "saved_list")
          assertProtectedChronology(second, chronologyMarker, "plain saved refusal")
          assert.equal(
            mismatchOf(requestTraceSince(plain, marker), plainSavedRefusalTrace, "plain saved refusal ordered requests"),
            undefined,
          )
          assert.equal(
            mismatchOf(mutationAttemptsSince(plain, marker), [], "plain saved refusal ordered attempts"),
            undefined,
          )
          stateMismatch(await snapshotState(plain), expectedPlainState, "plain saved post-refusal complete sibling state")
        } finally {
          await second.dispose()
        }
        assert.deepEqual(
          plainUserCalls.map((args) => [args[0], args.length, args[1] instanceof AbortSignal]),
          [
            ["work", 2, true],
            ["work", 2, true],
          ],
          "plain saved records every user call from beginning through refusal and disposal",
        )
      } finally {
        rmSync(plainRoot, { recursive: true, force: true })
      }
      const fake = fakeTelegram({
        data: { work: workData, personal: base.personal },
        now: () => CONFORMANCE_NOW_MS,
      })
      const expectedState = await snapshotState(fake)
      const userCalls: Array<readonly unknown[]> = []
      let switched = false
      const provider = {
        ...fake,
        async user(...args: unknown[]) {
          userCalls.push([...args])
          const answered = (await Reflect.apply(fake.user, fake, args)) as Awaited<ReturnType<FakeTelegram["user"]>>
          return args[0] === "work" && switched ? replacementUser : answered
        },
      }
      const first = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
        journalPath: join(root, "saved-first.sqlite"),
        access: "all",
      })
      let savedCursor = ""
      try {
        stateMismatch(await snapshotState(fake), expectedState, "saved replacement initial state")
        const marker = fake.calls.length
        const chronologyMarker = first.chronology.length
        const page = answerOf(await first.call("saved_list", cursorCase.input))
        assertPermissionChronology(first, chronologyMarker, "saved replacement first page", "work", "saved_list")
        assertProtectedChronology(first, chronologyMarker, "saved replacement first page")
        const expectedTrace = expectedRequestsForAccount(expectedCursorRequests("saved", "pages", 0), "work")
        assert.equal(mismatchOf(requestTraceSince(fake, marker), expectedTrace, "saved replacement first page requests"), undefined)
        assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], "saved replacement first page attempts"), undefined)
        const { cursor: rawCursor, ...pageAnswer } = page
        const expectedPage = expectedCursorPage(
          cursorCase,
          [expectedCursorEvent(cursorCase, "1000002:1", "Old saved one.", { mentioned: false, out: true, senderId: "1000002" })],
          true,
        )
        assert.equal(mismatchOf(pageAnswer, expectedPage, "saved replacement first page complete response"), undefined)
        savedCursor = requireCursor(rawCursor, "saved replacement first cursor")
        stateMismatch(await snapshotState(fake), expectedState, "saved replacement first page state")
      } finally {
        await first.dispose()
      }
      switched = true
      const second = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
        journalPath: join(root, "saved-second.sqlite"),
        access: "all",
      })
      try {
        stateMismatch(await snapshotState(fake), expectedState, "saved replacement pre-call state")
        const marker = fake.calls.length
        const chronologyMarker = second.chronology.length
        const page = answerOf(await second.call("saved_list", { ...cursorCase.input, cursor: savedCursor }))
        assertPermissionChronology(second, chronologyMarker, "saved replacement continuation", "work", "saved_list")
        assertProtectedChronology(second, chronologyMarker, "saved replacement continuation")
        assert.equal(
          mismatchOf(requestTraceSince(fake, marker), replacementSavedTrace, "saved replacement continuation ordered requests"),
          undefined,
        )
        assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], "saved replacement continuation attempts"), undefined)
        const { cursor: nextCursor, ...pageAnswer } = page
        const expectedReplacementPage = expectedCursorPage(
          cursorCase,
          [
            expectedCursorEvent(cursorCase, "9990001:3", "Replacement saved.", {
              mentioned: false,
              out: true,
              senderId: "9990001",
              senderName: "Replacement Owner",
            }),
          ],
          false,
        )
        expectedReplacementPage["owner"] = replacementOwner
        assert.equal(
          mismatchOf(pageAnswer, expectedReplacementPage, "saved replacement continuation complete leaked response"),
          undefined,
        )
        const continuationCursor = requireCursor(nextCursor, "saved replacement continuation cursor")
        assert.notEqual(continuationCursor, savedCursor, "saved replacement continuation returns a new cursor")
        stateMismatch(await snapshotState(fake), expectedState, "saved replacement continuation state")
      } finally {
        await second.dispose()
      }
      assert.deepEqual(
        userCalls.map((args) => [args[0], args.length, args[1] instanceof AbortSignal]),
        [
          ["work", 2, true],
          ["work", 2, true],
        ],
        "saved replacement records every user call from beginning through disposal",
      )
      return
    }
    const fake = cursorCase.fake()
    const expectedState = await snapshotState(fake)
    const switchedGenericTrace = expectedRequestsForAccount(expectedCursorRequests(cursorCase.id, "pages", 1), "work")
    const userCalls: Array<readonly unknown[]> = []
    let switched = false
    const provider = {
      ...fake,
      async user(...args: unknown[]) {
        userCalls.push([...args])
        const answered = (await Reflect.apply(fake.user, fake, args)) as Awaited<ReturnType<FakeTelegram["user"]>>
        return args[0] === "work" && switched ? replacementUser : answered
      },
    }
    const first = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
      journalPath: join(root, "first.sqlite"),
      access: "all",
    })
    let cursor = ""
    try {
      stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} owner-gap initial state`)
      const marker = fake.calls.length
      const chronologyMarker = first.chronology.length
      const page = answerOf(await first.call(cursorCase.method, cursorCase.input))
      assertPermissionChronology(first, chronologyMarker, `${cursorCase.method} owner-gap first page`, "work", cursorCase.method)
      assertProtectedChronology(first, chronologyMarker, `${cursorCase.method} owner-gap first page`)
      const expectedTrace = expectedRequestsForAccount(expectedCursorRequests(cursorCase.id, "pages", 0), "work")
      assert.equal(mismatchOf(requestTraceSince(fake, marker), expectedTrace, `${cursorCase.method} owner-gap first requests`), undefined)
      assert.equal(mismatchOf(mutationAttemptsSince(fake, marker), [], `${cursorCase.method} owner-gap first attempts`), undefined)
      const { cursor: rawCursor, ...pageAnswer } = page
      const expectedPage = expectedCursorPage(
        cursorCase,
        [
          expectedCursorEvent(cursorCase, cursorCase.expectedAll[0] as string, "Cursor one.", {
            mentioned: cursorCase.id === "direct" || cursorCase.id === "mentions",
            out: false,
            senderId: cursorCase.senderId,
          }),
        ],
        true,
      )
      expectedPage["owner"] = oldOwner
      assert.equal(mismatchOf(pageAnswer, expectedPage, `${cursorCase.method} owner-gap first complete response`), undefined)
      cursor = requireCursor(rawCursor, `${cursorCase.method} owner first cursor`)
      stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} owner-gap first state`)
    } finally {
      await first.dispose()
    }
    switched = true
    const second = await registered(runtimeFor(undefined, { provider, now: () => CONFORMANCE_NOW_MS }), {
      journalPath: join(root, "second.sqlite"),
      access: "all",
    })
    try {
      stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} owner-gap pre-call state`)
      const marker = fake.calls.length
      const chronologyMarker = second.chronology.length
      const page = answerOf(await second.call(cursorCase.method, { ...cursorCase.input, cursor }))
      assertPermissionChronology(second, chronologyMarker, `${cursorCase.method} owner-gap continuation`, "work", cursorCase.method)
      assertProtectedChronology(second, chronologyMarker, `${cursorCase.method} owner-gap continuation`)
      assert.equal(
        mismatchOf(requestTraceSince(fake, marker), switchedGenericTrace, `${cursorCase.method} owner-gap continuation ordered requests`),
        undefined,
      )
      assert.equal(
        mismatchOf(mutationAttemptsSince(fake, marker), [], `${cursorCase.method} owner-gap continuation attempts`),
        undefined,
      )
      const { cursor: nextCursor, ...pageAnswer } = page
      const expectedContinuation = expectedCursorPage(
        cursorCase,
        [
          expectedCursorEvent(cursorCase, cursorCase.expectedAll[1] as string, "Cursor two.", {
            mentioned: cursorCase.id === "direct" || cursorCase.id === "mentions",
            out: false,
            senderId: cursorCase.senderId,
          }),
        ],
        true,
      )
      expectedContinuation["owner"] = replacementOwner
      assert.equal(
        mismatchOf(pageAnswer, expectedContinuation, `${cursorCase.method} owner-gap continuation complete leaked response`),
        undefined,
      )
      const continuationCursor = requireCursor(nextCursor, `${cursorCase.method} owner-gap continuation cursor`)
      assert.notEqual(continuationCursor, cursor, `${cursorCase.method} owner-gap continuation returns a new cursor`)
      stateMismatch(await snapshotState(fake), expectedState, `${cursorCase.method} owner-gap continuation state`)
    } finally {
      await second.dispose()
    }
    assert.deepEqual(
      userCalls.map((args) => [args[0], args.length, args[1] instanceof AbortSignal]),
      [
        ["work", 2, true],
        ["work", 2, true],
      ],
      `${cursorCase.method} owner-gap records every user call from beginning through disposal`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

for (const cursorMethod of ["events_list", "direct_list", "mentions_list", "saved_list"] as const) {
  test(`documents owner-substitution runtime gap for ${cursorMethod} pending we-the-rebel-alliance/telegram-plugin#53`, async () => {
    await expectOwnerSubstitutionRuntimeGap(cursorMethod)
  })
}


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
      const planId = requirePlanId(preview["planId"], "wrong-controls planId")
      const wrongCommit = await bracketedRefusal(
        fake,
        undefined,
        initialExpected,
        "wrong-account failed send",
        PLAN_INVALID_REFUSAL,
        () => plugin.rpc(sendCase.commit as string, { planId, account: "personal" }),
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

    const fixtureRefusals: ReadonlyArray<readonly [string, RawRefusal, () => Promise<unknown>]> = [
      [
        "empty-state wrong-file_read fixture",
        fixtureMismatch("fixture.state", emptyStateFixture.state, fixture.state),
        () => telegramConformanceCases(emptyStateFixture),
      ],
      [
        "wrong-file_read fixture",
        fixtureMismatch("fixture.expectedEffects", wrongFileReadFixture.expectedEffects, fixture.expectedEffects),
        () => telegramConformanceCases(wrongFileReadFixture),
      ],
      [
        "wrong-account fixture",
        fixtureMismatch("fixture.expectedEffects", wrongAccountFixture.expectedEffects, fixture.expectedEffects),
        () => telegramConformanceCases(wrongAccountFixture),
      ],
      [
        "wrong-state deletion fixture",
        fixtureMismatch("factory fixture.state", wrongStateFixture.state, fixture.state),
        () => createFixture(() => wrongStateFixture, (value) => value === wrongStateFixture),
      ],
      [
        "wrong-plugin fixture",
        fixtureInvalid("factory fixture plugin is wrong, expected telegram"),
        () => createFixture(() => wrongPluginFixture, (value) => value === wrongPluginFixture),
      ],
      [
        "wrong-plugin cases",
        fixtureInvalid("fixture plugin is wrong, expected telegram"),
        () => telegramConformanceCases(wrongPluginFixture),
      ],
    ]
    for (const [label, expectedRefusal, action] of fixtureRefusals) {
      const refused = await bracketedRefusal(controlFake, undefined, controlExpected, label, expectedRefusal, action)
      assert.equal(refused.code, "SYNTHETIC_FIXTURE_INVALID", label)
    }

    const notTrustedFactoryFixture = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "untrusted plain fixture",
      fixtureInvalid("factory fixture is not frozen"),
      () => createFixture(() => ({ kind: "synthetic-provider-fixture" }) as unknown as SyntheticProviderFixture),
    )
    assert.equal(notTrustedFactoryFixture.code, "SYNTHETIC_FIXTURE_INVALID")

    const frozenMutation = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "frozen spec mutation",
      rawRefusal("Cannot delete property 'accounts' of #<Object>", undefined, "TypeError"),
      () =>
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
    assert.equal(secondKit.isTrustedSyntheticFixture(externalFixture), true)
    assert.equal(isTrustedSyntheticFixture(externalFixture), false)
    const verifiedExternalFixture = await createFixture(secondKit.syntheticProviderFixture, secondKit.isTrustedSyntheticFixture)
    assert.equal(secondKit.isTrustedSyntheticFixture(verifiedExternalFixture), true)
    assert.equal(isTrustedSyntheticFixture(verifiedExternalFixture), false)
    const noLocalTrust = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "second module fixture without verifier",
      fixtureUntrusted("pass a fixture trusted by the matching contract module or verifier"),
      () => telegramConformanceCases(externalFixture),
    )
    assert.equal(noLocalTrust.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const externalCases = await telegramConformanceCases(externalFixture, secondKit.isTrustedSyntheticFixture)
    assert.equal(externalCases.cases.length, 19)
    assert.equal(externalCases.fixture, externalFixture)
    const refusedVerifier = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "refused injected verifier",
      fixtureUntrusted("the supplied trust verifier refused the fixture"),
      () => telegramConformanceCases(externalFixture, () => false),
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
    const frozenCloneFromFactory = await createFixture(() => frozenClone)
    assert.equal(isTrustedSyntheticFixture(frozenCloneFromFactory), false)
    const frozenCloneCasesRefusal = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "frozen clone without local trust",
      fixtureUntrusted("pass a fixture trusted by the matching contract module or verifier"),
      () => telegramConformanceCases(frozenClone),
    )
    assert.equal(frozenCloneCasesRefusal.code, "SYNTHETIC_FIXTURE_UNTRUSTED")

    const mutableSpread = { ...fixture }
    const mutableSpreadRefusal = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "mutable spread fixture",
      fixtureInvalid("factory fixture is not frozen"),
      () => createFixture(() => mutableSpread as SyntheticProviderFixture),
    )
    assert.equal(mutableSpreadRefusal.code, "SYNTHETIC_FIXTURE_INVALID")
    const spreadCasesRefusal = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "mutable spread cases",
      fixtureUntrusted("pass a fixture trusted by the matching contract module or verifier"),
      () => telegramConformanceCases(mutableSpread as SyntheticProviderFixture),
    )
    assert.equal(spreadCasesRefusal.code, "SYNTHETIC_FIXTURE_UNTRUSTED")
    const externalOnlyOptions = Object.freeze({
      ...fixture,
      options: Object.freeze({}),
      mcpStatus: Object.freeze({}),
    }) as unknown as SyntheticProviderFixture
    const acceptedNewerPublicFields = await createFixture(() => externalOnlyOptions)
    assert.equal(isTrustedSyntheticFixture(acceptedNewerPublicFields), false)
    const badOptions = Object.freeze({
      ...fixture,
      options: Object.freeze({ unexpected: true }),
    }) as unknown as SyntheticProviderFixture
    const badOptionsRefusal = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "unexpected newer options",
      fixtureMismatch("factory fixture.options", (badOptions as unknown as Record<string, unknown>)["options"], {}),
      () => createFixture(() => badOptions),
    )
    assert.equal(badOptionsRefusal.code, "SYNTHETIC_FIXTURE_INVALID")
    const strayUncertain = Object.freeze({
      ...fixture,
      uncertain: Object.freeze({ method: "commit_send" }),
    }) as unknown as SyntheticProviderFixture
    const strayUntrusted = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "stray uncertain without verifier",
      fixtureInvalid("factory fixture has an unexpected own field uncertain"),
      () => createFixture(() => strayUncertain),
    )
    assert.equal(strayUntrusted.code, "SYNTHETIC_FIXTURE_INVALID")
    const strayRefusal = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "stray uncertain fixture",
      fixtureInvalid("factory fixture has an unexpected own field uncertain"),
      () => createFixture(() => strayUncertain, (value) => value === strayUncertain),
    )
    assert.equal(strayRefusal.code, "SYNTHETIC_FIXTURE_INVALID")
    const wrongKindFactory = await bracketedRefusal(
      controlFake,
      undefined,
      controlExpected,
      "wrong-kind factory",
      fixtureInvalid("factory fixture is not frozen"),
      () => createFixture(() => ({ kind: "wrong", plugin: "telegram" }) as unknown as SyntheticProviderFixture),
    )
    assert.equal(wrongKindFactory.code, "SYNTHETIC_FIXTURE_INVALID")
    for (const [label, mutateSpec] of [
      ["hidden answerAsk wrapper", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, answerAsk: () => "deny" as const })],
      ["hidden fetch wrapper", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, fetch: () => ({ status: 200, body: {} }) })],
      ["hidden mcp wrapper", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, mcp: { tools: [], call: () => null } })],
    ] as const) {
      const refused = await bracketedRefusal(
        controlFake,
        undefined,
        controlExpected,
        label,
        fixtureUntrusted("a wrapped local factory must be the default factory or supply an explicit verifier"),
        () => createFixture((spec) => syntheticProviderFixture(mutateSpec(spec))),
      )
      assert.equal(refused.code, "SYNTHETIC_FIXTURE_UNTRUSTED", label)
    }
    const hiddenFieldCopies: ReadonlyArray<readonly [string, RawRefusal, () => SyntheticProviderFixture]> = [
      [
        "null accounts copy",
        fixtureMismatch("factory fixture.accounts", null, fixture.accounts),
        () => {
          const copy = { ...fixture, accounts: null } as unknown as SyntheticProviderFixture
          return freezeClone(copy) as SyntheticProviderFixture
        },
      ],
      [
        "hidden uncertain copy",
        fixtureInvalid("factory fixture.uncertain is not an enumerable frozen data field"),
        () => {
          const copy = { ...fixture }
          Object.defineProperty(copy, "uncertain", { value: Object.freeze({ method: "extra" }) })
          return freezeClone(copy) as SyntheticProviderFixture
        },
      ],
      [
        "extra field copy",
        fixtureInvalid("factory fixture has an unexpected own field extra"),
        () => {
          const copy = { ...fixture, extra: null } as unknown as SyntheticProviderFixture
          return freezeClone(copy) as SyntheticProviderFixture
        },
      ],
      [
        "hidden symbol copy",
        fixtureInvalid("factory fixture has a hidden symbol field"),
        () => {
          const copy = { ...fixture }
          Object.defineProperty(copy, Symbol("extra"), { value: true })
          return freezeClone(copy) as SyntheticProviderFixture
        },
      ],
    ]
    for (const [label, expectedRefusal, makeCopy] of hiddenFieldCopies) {
      const refused = await bracketedRefusal(
        controlFake,
        undefined,
        controlExpected,
        label,
        expectedRefusal,
        () => createFixture(() => makeCopy()),
      )
      assert.equal(refused.code, "SYNTHETIC_FIXTURE_INVALID", label)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
