// Rewrites fixtures/conformance.json from the plugin's fake Telegram port.
//
//   npm run fixtures
//
// This script records this plugin's fake port: it is deterministic, so every recorded answer can be rebuilt after a
// change to the fake port, the handlers or the manifest. Recording from a real account needs a signed-in account and
// `npx plugin-kit record --account <alias>`; nobody has run it, so the committed fixture comes from this fake script.
import { createHash, createPrivateKey, createPublicKey } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { manifest, packageName } from "../src/manifest.ts"
import { fakeTelegram, WORK, WORK_USER } from "../test/support/fake.ts"
import { FIXTURE_NOW, run, runtimeFor } from "../test/support/handlers.ts"
import { registered } from "../test/support/register.ts"

const runtime = runtimeFor()
const aliases = ["work", "personal"]
const account = "work"
const status = await run(runtime, "status", {})
const accountsList = await run(runtime, "accounts_list", {})
const probe = {}
for (const alias of aliases) probe[alias] = await run(runtime, "probe", {}, alias)

const signedOut = runtimeFor(undefined, { provider: fakeTelegram({ signedOut: ["work"] }) })
let refusal
try {
  await run(signedOut, "probe", {}, "work")
  throw new Error("expected the signed-out probe to refuse")
} catch (error) {
  refusal = error instanceof Error ? error.message : String(error)
}

// The feeds record at one fixed clock, so every page, cursor and asOf time is byte-for-byte repeatable.
const sourcesRuntime = runtimeFor(undefined, { now: () => FIXTURE_NOW })
const since = "2026-11-18T00:00:00Z"
const workSupergroup = "-1000000700000001"
const workFolder = "1"
const designSupergroup = "-1000000500000001"

const chatsDefault = await run(
  sourcesRuntime,
  "events_list",
  { since },
  account,
)
const chatsFirst = await run(
  sourcesRuntime,
  "events_list",
  { scope: { chats: [workSupergroup] }, since, limit: 1 },
  account,
)
const chatsSecond = await run(
  sourcesRuntime,
  "events_list",
  { scope: { chats: [workSupergroup] }, cursor: chatsFirst.cursor, limit: 1 },
  account,
)
const chatsFolder = await run(
  sourcesRuntime,
  "events_list",
  { scope: { folders: [workFolder] }, since },
  account,
)
const directPage = await run(sourcesRuntime, "direct_list", { since }, account)
const mentionsPage = await run(sourcesRuntime, "mentions_list", { since }, account)
const savedPage = await run(sourcesRuntime, "saved_list", { since }, account)
const chatsSnapshotAnswer = await run(sourcesRuntime, "chats_snapshot", { source: "chats-list" }, account)
const inboxSnapshotAnswer = await run(sourcesRuntime, "inbox_snapshot", { source: "inbox" }, account)
const foldersSnapshotAnswer = await run(sourcesRuntime, "folders_snapshot", { source: "folders" }, account)
const sourceProbe = async (source) => ({ answer: await run(sourcesRuntime, "probe", { source }, account) })
const suggest = { answer: await run(sourcesRuntime, "chats_list", { limit: 64 }, account) }

const designScope = { chats: [designSupergroup] }
const personalEvents = await run(
  sourcesRuntime,
  "events_list",
  { scope: designScope, since, limit: 100 },
  "personal",
)
const threadEvent = personalEvents.events.find((event) => typeof event.thread === "string")
if (threadEvent === undefined) throw new Error("the fixture found no event with a thread field")
const threadInput = {
  account: "personal",
  scope: designScope,
  fields: { thread: threadEvent.thread },
}
const threadAnswer = await run(
  sourcesRuntime,
  "thread_read",
  { scope: threadInput.scope, fields: threadInput.fields },
  threadInput.account,
)

let cursorCode = "UNKNOWN"
try {
  await run(
    sourcesRuntime,
    "events_list",
    { scope: { chats: [workSupergroup] }, cursor: chatsFirst.cursor, limit: 1 },
    "personal",
  )
} catch (error) {
  if (typeof error === "object" && error !== null && "code" in error) cursorCode = String(error.code)
}

const sources = {
  "telegram.chats": {
    cases: [
      {
        name: "the work account, default scope omitted",
        input: { account, since },
        expect: "page",
        answer: chatsDefault,
      },
      {
        name: "the work account, one chat",
        input: { account, scope: { chats: [workSupergroup] }, since, limit: 1 },
        expect: "page",
        answer: chatsFirst,
      },
      {
        name: "the work account, the chat's next page by cursor",
        input: {
          account,
          scope: { chats: [workSupergroup] },
          cursor: chatsFirst.cursor,
          limit: 1,
        },
        expect: "page",
        answer: chatsSecond,
      },
      {
        name: "the work account, one folder",
        input: { account, scope: { folders: [workFolder] }, since },
        expect: "page",
        answer: chatsFolder,
      },
    ],
    probe: await sourceProbe("chats"),
    details: [
      {
        id: "telegram.chats.thread",
        event: { thread: threadEvent.thread },
        input: threadInput,
        answer: threadAnswer,
      },
    ],
    suggest,
  },
  "telegram.direct": {
    cases: [
      {
        name: "the work account, private chats",
        input: { account, since },
        expect: "page",
        answer: directPage,
      },
    ],
    probe: await sourceProbe("direct"),
  },
  "telegram.mentions": {
    cases: [
      {
        name: "the work account, mentions",
        input: { account, since },
        expect: "page",
        answer: mentionsPage,
      },
    ],
    probe: await sourceProbe("mentions"),
  },
  "telegram.saved": {
    cases: [
      {
        name: "the work account, Saved Messages",
        input: { account, since },
        expect: "page",
        answer: savedPage,
      },
    ],
    probe: await sourceProbe("saved"),
  },
  "telegram.chats.list": {
    snapshot: {
      input: { account, source: "chats-list" },
      answer: chatsSnapshotAnswer,
    },
    probe: await sourceProbe("chats-list"),
  },
  "telegram.inbox": {
    snapshot: {
      input: { account, source: "inbox" },
      answer: inboxSnapshotAnswer,
    },
    probe: await sourceProbe("inbox"),
  },
  "telegram.folders": {
    snapshot: {
      input: { account, source: "folders" },
      answer: foldersSnapshotAnswer,
    },
    probe: await sourceProbe("folders"),
  },
}

// The one action: a real `notify` write, previewed and then committed. The recorded preview is what a person sees, so
// it carries the preview fields and not the private user id the commit reads from the stored plan.
const sendInput = { to: "-1000000700000001", text: "A message from the telegram plugin." }
const planned = await run(runtime, "plan_send", sendInput, account)
const preview = {
  output: planned.output,
  reaches: planned.reaches,
  changes: planned.changes,
  cost: planned.cost,
  trust: planned.trust,
}
const commit = await run(
  runtime,
  "commit_send",
  { planId: "plan_fixture_send_1" },
  account,
  { ok: true, agents: [] },
  { plan: planned },
)

// The reply action records on a fresh fake, so its first message id is the same on every replay.
const replyRuntime = runtimeFor()
const replyInput = { chat: "-1000000700000001", message: 2, text: "A reply from the telegram plugin." }
const replyPlanned = await run(replyRuntime, "plan_reply", replyInput, account)
const replyPreview = {
  output: replyPlanned.output,
  reaches: replyPlanned.reaches,
  changes: replyPlanned.changes,
  cost: replyPlanned.cost,
  trust: replyPlanned.trust,
}
const replyCommit = await run(
  replyRuntime,
  "commit_reply",
  { planId: "plan_fixture_reply_1" },
  account,
  { ok: true, agents: [] },
  { plan: replyPlanned },
)

// The edit action records on a fresh fake, on an own message of the work account.
const editRuntime = runtimeFor()
const editInput = { chat: "1000002", message: 1, text: "An edit from the telegram plugin." }
const editPlanned = await run(editRuntime, "plan_edit", editInput, account)
const editPreview = {
  output: editPlanned.output,
  reaches: editPlanned.reaches,
  changes: editPlanned.changes,
  cost: editPlanned.cost,
  trust: editPlanned.trust,
}
const editCommit = await run(
  editRuntime,
  "commit_edit",
  { planId: "plan_fixture_edit_1" },
  account,
  { ok: true, agents: [] },
  { plan: editPlanned },
)

// The delete action records on a fresh fake, on an own message of the work account.
const deleteRuntime = runtimeFor()
const deleteInput = { chat: "1000002", message: 1 }
const deletePlanned = await run(deleteRuntime, "plan_delete", deleteInput, account)
const deletePreview = {
  output: deletePlanned.output,
  reaches: deletePlanned.reaches,
  changes: deletePlanned.changes,
  cost: deletePlanned.cost,
  trust: deletePlanned.trust,
}
const deleteCommit = await run(
  deleteRuntime,
  "commit_delete",
  { planId: "plan_fixture_delete_1" },
  account,
  { ok: true, agents: [] },
  { plan: deletePlanned },
)

// The local actions record on fresh fakes. Their previews carry no reaches, because the effect stays with the account.
const markReadRuntime = runtimeFor()
const markReadInput = { chat: "-1000000700000001" }
const markReadPlanned = await run(markReadRuntime, "plan_mark_read", markReadInput, account)
const markReadPreview = {
  output: markReadPlanned.output,
  changes: markReadPlanned.changes,
  cost: markReadPlanned.cost,
  trust: markReadPlanned.trust,
}
const markReadCommit = await run(
  markReadRuntime,
  "commit_mark_read",
  { planId: "plan_fixture_mark_read_1" },
  account,
  { ok: true, agents: [] },
  { plan: markReadPlanned },
)

const draftRuntime = runtimeFor()
const draftInput = { chat: "2100101", text: "A draft from the telegram plugin." }
const draftPlanned = await run(draftRuntime, "plan_draft", draftInput, account)
const draftPreview = {
  output: draftPlanned.output,
  changes: draftPlanned.changes,
  cost: draftPlanned.cost,
  trust: draftPlanned.trust,
}
const draftCommit = await run(
  draftRuntime,
  "commit_draft",
  { planId: "plan_fixture_draft_1" },
  account,
  { ok: true, agents: [] },
  { plan: draftPlanned },
)

const noteRuntime = runtimeFor()
const noteInput = { text: "A note from the telegram plugin." }
const notePlanned = await run(noteRuntime, "plan_note", noteInput, account)
const notePreview = {
  output: notePlanned.output,
  changes: notePlanned.changes,
  cost: notePlanned.cost,
  trust: notePlanned.trust,
}
const noteCommit = await run(
  noteRuntime,
  "commit_note",
  { planId: "plan_fixture_note_1" },
  account,
  { ok: true, agents: [] },
  { plan: notePlanned },
)

const reactRuntime = runtimeFor()
const reactInput = { chat: "2100101", message: 2, emoji: "👍" }
const reactPlanned = await run(reactRuntime, "plan_react", reactInput, account)
const reactPreview = {
  output: reactPlanned.output,
  reaches: reactPlanned.reaches,
  changes: reactPlanned.changes,
  cost: reactPlanned.cost,
  trust: reactPlanned.trust,
}
const reactCommit = await run(
  reactRuntime,
  "commit_react",
  { planId: "plan_fixture_react_1" },
  account,
  { ok: true, agents: [] },
  { plan: reactPlanned },
)

// The schedule action records at a fixed clock, so the preview's time and its bounds are repeatable.
const scheduleRuntime = runtimeFor(undefined, { now: () => FIXTURE_NOW })
const scheduleInput = { to: workSupergroup, text: "A scheduled message from the telegram plugin.", at: "2027-01-05T09:00:00Z" }
const schedulePlanned = await run(scheduleRuntime, "plan_schedule", scheduleInput, account)
const schedulePreview = {
  output: schedulePlanned.output,
  reaches: schedulePlanned.reaches,
  changes: schedulePlanned.changes,
  cost: schedulePlanned.cost,
  trust: schedulePlanned.trust,
}
const scheduleBefore = await run(scheduleRuntime, "scheduled_list", { chat: workSupergroup }, account)
const scheduleCommit = await run(
  scheduleRuntime,
  "commit_schedule",
  { planId: "plan_fixture_schedule_1" },
  account,
  { ok: true, agents: [] },
  { plan: schedulePlanned },
)
const scheduleAfter = await run(scheduleRuntime, "scheduled_list", { chat: workSupergroup }, account)
const undoInput = { chat: workSupergroup, scheduled: scheduleCommit.scheduled_id }
const undoPlanned = await run(scheduleRuntime, "plan_schedule_cancel", undoInput, account)
await run(
  scheduleRuntime,
  "commit_schedule_cancel",
  { planId: String(undoPlanned.planId) },
  account,
  { ok: true, agents: [] },
  { plan: undoPlanned },
)
const scheduleRestored = await run(scheduleRuntime, "scheduled_list", { chat: workSupergroup }, account)

// The schedule cancel action records on a seeded copy of the work account holding one own scheduled message.
const seededWork = {
  ...WORK,
  scheduled: {
    [workSupergroup]: [
      {
        chatId: workSupergroup,
        id: 1,
        sendAt: 1_800_000_000,
        out: true,
        from: { id: WORK_USER.id, name: WORK_USER.name },
        text: "A scheduled message for the work team.",
        files: [],
      },
    ],
  },
}
const scheduledRuntime = runtimeFor(undefined, { provider: fakeTelegram({ data: { work: seededWork } }), now: () => FIXTURE_NOW })
const scheduledSnapshotAnswer = await run(scheduledRuntime, "scheduled_snapshot", { source: "scheduled" }, account)
sources["telegram.scheduled"] = {
  snapshot: {
    input: { account, source: "scheduled" },
    answer: scheduledSnapshotAnswer,
  },
  probe: await sourceProbe("scheduled"),
  suggest,
}
const scheduledListInput = { chat: workSupergroup }
const scheduledListAnswer = await run(scheduledRuntime, "scheduled_list", scheduledListInput, account)
const cancelInput = { chat: workSupergroup, scheduled: 1 }
const cancelPlanned = await run(scheduledRuntime, "plan_schedule_cancel", cancelInput, account)
const cancelPreview = {
  output: cancelPlanned.output,
  changes: cancelPlanned.changes,
  cost: cancelPlanned.cost,
  trust: cancelPlanned.trust,
}
const cancelCommit = await run(
  scheduledRuntime,
  "commit_schedule_cancel",
  { planId: "plan_fixture_schedule_cancel_1" },
  account,
  { ok: true, agents: [] },
  { plan: cancelPlanned },
)

// The poll action records its preview, commit and the poll read on one fresh fake.
const pollRuntime = runtimeFor()
const pollInput = { to: workSupergroup, question: "Which day works for the release?", options: ["Tuesday", "Thursday"] }
const pollPlanned = await run(pollRuntime, "plan_poll", pollInput, account)
const pollPreview = {
  output: pollPlanned.output,
  reaches: pollPlanned.reaches,
  changes: pollPlanned.changes,
  cost: pollPlanned.cost,
  trust: pollPlanned.trust,
}
const pollCommit = await run(
  pollRuntime,
  "commit_poll",
  { planId: "plan_fixture_poll_1" },
  account,
  { ok: true, agents: [] },
  { plan: pollPlanned },
)
const pollReadInput = { chat: workSupergroup, message: pollCommit.message_id }
const pollReadAnswer = await run(pollRuntime, "poll_read", pollReadInput, account)

// The file read records into a temporary working folder that is removed; its answer carries only a relative path.
const fileChat = "1001"
const fileText = "invented notes\n"
const fileBytes = new TextEncoder().encode(fileText)
const fileWork = {
  ...WORK,
  chats: [
    ...WORK.chats,
    {
      id: fileChat,
      kind: "user",
      title: "File Notes",
      username: "filenotes",
      unread: 0,
      mentions: 0,
      lastMessageAt: 1795000000,
    },
  ],
  messages: {
    ...WORK.messages,
    [fileChat]: [
      {
        chatId: fileChat,
        id: 2,
        date: 1795000000,
        out: false,
        from: { id: "2000101", name: "Kai Example" },
        text: "Notes attached.",
        mentioned: false,
        files: [{ kind: "document", name: "notes.txt", mime: "text/plain", size: fileBytes.length }],
      },
    ],
  },
  fileBytes: { [fileChat]: { 2: [fileBytes] } },
}
const fileFolder = mkdtempSync(join(tmpdir(), "tg-fixture-"))
let fileReadInput
let fileReadAnswer
try {
  const fileRuntime = runtimeFor(undefined, {
    provider: fakeTelegram({ data: { work: fileWork } }),
    workingFolder: fileFolder,
  })
  fileReadInput = { chat: fileChat, message: 2 }
  fileReadAnswer = await run(fileRuntime, "file_read", fileReadInput, account)
} finally {
  rmSync(fileFolder, { recursive: true, force: true })
}

// The invite action records on a fresh fake, adding one existing private chat user to the work supergroup.
const inviteRuntime = runtimeFor()
const inviteInput = { chat: workSupergroup, user: "2100101" }
const invitePlanned = await run(inviteRuntime, "plan_invite", inviteInput, account)
const invitePreview = {
  output: invitePlanned.output,
  reaches: invitePlanned.reaches,
  changes: invitePlanned.changes,
  cost: invitePlanned.cost,
  trust: invitePlanned.trust,
}
const inviteCommit = await run(
  inviteRuntime,
  "commit_invite",
  { planId: "plan_fixture_invite_1" },
  account,
  { ok: true, agents: [] },
  { plan: invitePlanned },
)

// The forward action records on a fresh fake, forwarding one message from the work supergroup to Priya.
const forwardRuntime = runtimeFor()
const forwardInput = { from_chat: workSupergroup, message: 2, to: "2100101" }
const forwardPlanned = await run(forwardRuntime, "plan_forward", forwardInput, account)
const forwardPreview = {
  output: forwardPlanned.output,
  reaches: forwardPlanned.reaches,
  changes: forwardPlanned.changes,
  cost: forwardPlanned.cost,
  trust: forwardPlanned.trust,
}
const forwardCommit = await run(
  forwardRuntime,
  "commit_forward",
  { planId: "plan_fixture_forward_1" },
  account,
  { ok: true, agents: [] },
  { plan: forwardPlanned },
)

// The pin and unpin actions record on fresh fakes.
const pinRuntime = runtimeFor()
const pinInput = { chat: workSupergroup, message: 2, notify: false }
const pinPlanned = await run(pinRuntime, "plan_pin", pinInput, account)
const pinPreview = {
  output: pinPlanned.output,
  reaches: pinPlanned.reaches,
  changes: pinPlanned.changes,
  cost: pinPlanned.cost,
  trust: pinPlanned.trust,
}
const pinCommit = await run(
  pinRuntime,
  "commit_pin",
  { planId: "plan_fixture_pin_1" },
  account,
  { ok: true, agents: [] },
  { plan: pinPlanned },
)

const unpinRuntime = runtimeFor()
const unpinInput = { chat: workSupergroup, message: 2 }
const unpinPlanned = await run(unpinRuntime, "plan_unpin", unpinInput, account)
const unpinPreview = {
  output: unpinPlanned.output,
  changes: unpinPlanned.changes,
  cost: unpinPlanned.cost,
  trust: unpinPlanned.trust,
}
const unpinCommit = await run(
  unpinRuntime,
  "commit_unpin",
  { planId: "plan_fixture_unpin_1" },
  account,
  { ok: true, agents: [] },
  { plan: unpinPlanned },
)

// The archive action records on a fresh fake.
const archiveRuntime = runtimeFor()
const archiveInput = { chat: workSupergroup, archived: true }
const archivePlanned = await run(archiveRuntime, "plan_archive", archiveInput, account)
const archivePreview = {
  output: archivePlanned.output,
  changes: archivePlanned.changes,
  cost: archivePlanned.cost,
  trust: archivePlanned.trust,
}
const archiveCommit = await run(
  archiveRuntime,
  "commit_archive",
  { planId: "plan_fixture_archive_1" },
  account,
  { ok: true, agents: [] },
  { plan: archivePlanned },
)

// The poll-close action records on the pollRuntime that already holds an open own poll!
const pollCloseInput = { chat: workSupergroup, message: pollCommit.message_id }
const pollClosePlanned = await run(pollRuntime, "plan_poll_close", pollCloseInput, account)
const pollClosePreview = {
  output: pollClosePlanned.output,
  reaches: pollClosePlanned.reaches,
  changes: pollClosePlanned.changes,
  cost: pollClosePlanned.cost,
  trust: pollClosePlanned.trust,
}
const pollCloseCommit = await run(
  pollRuntime,
  "commit_poll_close",
  { planId: "plan_fixture_poll_close_1" },
  account,
  { ok: true, agents: [] },
  { plan: pollClosePlanned },
)

// The file-export action records into a temporary working folder that is removed.
const fileExportFolder = mkdtempSync(join(tmpdir(), "tg-export-fixture-"))
let fileExportInput
let fileExportPreview
let fileExportCommit
try {
  const fileExportRuntime = runtimeFor(undefined, {
    provider: fakeTelegram({ data: { work: fileWork } }),
    workingFolder: fileExportFolder,
  })
  fileExportInput = { chat: fileChat, message: 2 }
  const fileExportPlanned = await run(fileExportRuntime, "plan_file_export", fileExportInput, account)
  fileExportPreview = {
    output: fileExportPlanned.output,
    changes: fileExportPlanned.changes,
    cost: fileExportPlanned.cost,
    trust: fileExportPlanned.trust,
  }
  fileExportCommit = await run(
    fileExportRuntime,
    "commit_file_export",
    { planId: "plan_fixture_file_export_1" },
    account,
    { ok: true, agents: [] },
    { plan: fileExportPlanned },
  )
} finally {
  rmSync(fileExportFolder, { recursive: true, force: true })
}

// The RPC confirmation: every commit refuses a valid synthetic plan when its ask is denied under ask-changes.
const pollSeededWork = {
  ...seededWork,
  messages: {
    ...seededWork.messages,
    [workSupergroup]: [
      ...(seededWork.messages[workSupergroup] ?? []),
      {
        chatId: workSupergroup,
        id: 99,
        date: 1795000000,
        out: true,
        from: { id: WORK_USER.id, name: WORK_USER.name },
        text: "",
        mentioned: false,
        files: [],
      },
    ],
  },
  polls: {
    [workSupergroup]: {
      99: {
        question: "Open synthetic poll?",
        options: [{ text: "Yes", voters: 0 }, { text: "No", voters: 0 }],
        totalVoters: 0,
        closed: false,
        multiple: false,
        anonymous: true,
        quiz: false,
      },
    },
  },
}
const confirmationCases = [
  { plan: "plan_send", commit: "commit_send", input: sendInput },
  { plan: "plan_reply", commit: "commit_reply", input: replyInput },
  { plan: "plan_edit", commit: "commit_edit", input: editInput },
  { plan: "plan_delete", commit: "commit_delete", input: deleteInput },
  { plan: "plan_mark_read", commit: "commit_mark_read", input: markReadInput },
  { plan: "plan_draft", commit: "commit_draft", input: draftInput },
  { plan: "plan_note", commit: "commit_note", input: noteInput },
  { plan: "plan_react", commit: "commit_react", input: reactInput },
  { plan: "plan_schedule", commit: "commit_schedule", input: scheduleInput, seeded: true },
  { plan: "plan_schedule_cancel", commit: "commit_schedule_cancel", input: cancelInput, seeded: true },
  { plan: "plan_poll", commit: "commit_poll", input: pollInput },
  { plan: "plan_invite", commit: "commit_invite", input: inviteInput },
  { plan: "plan_forward", commit: "commit_forward", input: forwardInput },
  { plan: "plan_pin", commit: "commit_pin", input: pinInput },
  { plan: "plan_unpin", commit: "commit_unpin", input: unpinInput },
  { plan: "plan_archive", commit: "commit_archive", input: archiveInput },
  { plan: "plan_poll_close", commit: "commit_poll_close", input: { chat: workSupergroup, message: 99 }, pollSeeded: true },
  { plan: "plan_file_export", commit: "commit_file_export", input: fileExportInput, fileSeeded: true },
]
const rpcCalls = []
for (const entry of confirmationCases) {
  const tempDir = entry.fileSeeded === true ? mkdtempSync(join(tmpdir(), "tg-rpc-export-")) : undefined
  const fake = fakeTelegram(
    entry.pollSeeded === true
      ? { data: { work: pollSeededWork } }
      : entry.fileSeeded === true
        ? { data: { work: fileWork } }
        : entry.seeded === true
          ? { data: { work: seededWork } }
          : {},
  )
  const plugin = await registered(
    runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW, ...(tempDir === undefined ? {} : { workingFolder: tempDir }) }),
    { access: "ask-changes", answer: "allow" },
  )
  try {
    const preview = await plugin.call(entry.plan, { account, ...entry.input })
    const planId = String(preview.planId)
    plugin.setAnswer("deny")
    let code = "UNKNOWN"
    try {
      await plugin.rpc(entry.commit, { planId })
    } catch (error) {
      const held = error
      code = String(
        held?.data?.code ?? /^([A-Z][A-Z0-9_]+):/.exec(held instanceof Error ? held.message : String(held))?.[1] ?? "UNAVAILABLE",
      )
    }
    rpcCalls.push({ method: entry.commit, ask: "denied", expect: { code } })
  } finally {
    await plugin.dispose()
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true })
  }
}

// The grants the action's host signs: one that verifies, and the four refusals #40 asks every adopter to prove.
// The key comes from a fixed seed so recording twice gives the same fixture bytes.
const seed = createHash("sha256").update("telegram-plugin conformance fixture host key").digest()
const privateKey = createPrivateKey({
  key: Buffer.concat([
    Buffer.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]),
    seed,
  ]),
  format: "der",
  type: "pkcs8",
})
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString()
const nowSeconds = 1_800_000_000
const audience = packageName
const consumer = "consumer:fixture"
const act = "telegram.send"
const capability = "telegram.commit_send"
const replyAct = "telegram.reply"
const replyCapability = "telegram.commit_reply"
const editAct = "telegram.edit"
const editCapability = "telegram.commit_edit"
const deleteAct = "telegram.delete"
const deleteCapability = "telegram.commit_delete"
const scheduleAct = "telegram.schedule"
const scheduleCapability = "telegram.commit_schedule"
const pollAct = "telegram.poll"
const pollCapability = "telegram.commit_poll"
const inviteAct = "telegram.invite"
const inviteCapability = "telegram.commit_invite"
const reactAct = "telegram.react"
const reactCapability = "telegram.commit_react"
const forwardAct = "telegram.forward"
const forwardCapability = "telegram.commit_forward"
const pinAct = "telegram.pin"
const pinCapability = "telegram.commit_pin"
const pollCloseAct = "telegram.poll-close"
const pollCloseCapability = "telegram.commit_poll_close"
const manifestDigest = manifestHash(manifest)
const commitInput = { planId: "plan_fixture_send_1" }
const replyCommitInput = { planId: "plan_fixture_reply_1" }
const editCommitInput = { planId: "plan_fixture_edit_1" }
const deleteCommitInput = { planId: "plan_fixture_delete_1" }
const scheduleCommitInput = { planId: "plan_fixture_schedule_1" }
const pollCommitInput = { planId: "plan_fixture_poll_1" }
const inviteCommitInput = { planId: "plan_fixture_invite_1" }
const reactCommitInput = { planId: "plan_fixture_react_1" }
const forwardCommitInput = { planId: "plan_fixture_forward_1" }
const pinCommitInput = { planId: "plan_fixture_pin_1" }
const pollCloseCommitInput = { planId: "plan_fixture_poll_close_1" }
let minted = 0

/** One signer for an action, over the fixture's own host key. */
function signer(defaults) {
  return (overrides = {}) => {
    minted += 1
    return signGrant({
      key: privateKey,
      kid: "host_2026_12",
      audience,
      consumer,
      account,
      scope: {},
      manifest: manifestDigest,
      iat: nowSeconds - 5,
      exp: nowSeconds + 55,
      jti: `telegram_send_${minted}`,
      cfm: true,
      ...defaults,
      ...overrides,
    })
  }
}

/** The five grant cases for one action, with the token always written as shorthand. */
function grantCases(prefix, sign, input, request) {
  const cases = []
  {
    const token = sign()
    cases.push({ name: `${prefix}valid`, token, input, request, store: { used: [] }, expect: { ok: true } })
  }
  {
    const token = sign({ audience: "@we-the-rebel-alliance/other-plugin" })
    cases.push({ name: `${prefix}wrong-audience`, token, input, request, store: { used: [] }, expect: { ok: false, code: "GRANT_AUDIENCE_MISMATCH" } })
  }
  {
    const token = sign()
    cases.push({ name: `${prefix}digest-mismatch`, token, input: { planId: "plan_fixture_other" }, request, store: { used: [] }, expect: { ok: false, code: "GRANT_DIGEST_MISMATCH" } })
  }
  {
    const token = sign({ iat: nowSeconds - 120, exp: nowSeconds - 60 })
    cases.push({ name: `${prefix}expired`, token, input, request, store: { used: [] }, expect: { ok: false, code: "GRANT_EXPIRED" } })
  }
  {
    const token = sign()
    const jti = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).jti
    cases.push({ name: `${prefix}replayed`, token, input, request, store: { used: [jti] }, expect: { ok: false, code: "GRANT_REPLAYED" } })
  }
  return cases
}

const request = { act, actions: { [act]: "required" }, audience, consumer, capability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const replyRequest = { act: replyAct, actions: { [replyAct]: "required" }, audience, consumer, capability: replyCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const editRequest = { act: editAct, actions: { [editAct]: "required" }, audience, consumer, capability: editCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const deleteRequest = { act: deleteAct, actions: { [deleteAct]: "required" }, audience, consumer, capability: deleteCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const scheduleRequest = { act: scheduleAct, actions: { [scheduleAct]: "required" }, audience, consumer, capability: scheduleCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const pollRequest = { act: pollAct, actions: { [pollAct]: "required" }, audience, consumer, capability: pollCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const inviteRequest = { act: inviteAct, actions: { [inviteAct]: "required" }, audience, consumer, capability: inviteCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const reactRequest = { act: reactAct, actions: { [reactAct]: "required" }, audience, consumer, capability: reactCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const forwardRequest = { act: forwardAct, actions: { [forwardAct]: "required" }, audience, consumer, capability: forwardCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const pinRequest = { act: pinAct, actions: { [pinAct]: "required" }, audience, consumer, capability: pinCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const pollCloseRequest = { act: pollCloseAct, actions: { [pollCloseAct]: "required" }, audience, consumer, capability: pollCloseCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const signSend = signer({ act, capability, input: commitInput })
const signReply = signer({ act: replyAct, capability: replyCapability, input: replyCommitInput })
const signEdit = signer({ act: editAct, capability: editCapability, input: editCommitInput })
const signDelete = signer({ act: deleteAct, capability: deleteCapability, input: deleteCommitInput })
const signSchedule = signer({ act: scheduleAct, capability: scheduleCapability, input: scheduleCommitInput })
const signPoll = signer({ act: pollAct, capability: pollCapability, input: pollCommitInput })
const signInvite = signer({ act: inviteAct, capability: inviteCapability, input: inviteCommitInput })
const signReact = signer({ act: reactAct, capability: reactCapability, input: reactCommitInput })
const signForward = signer({ act: forwardAct, capability: forwardCapability, input: forwardCommitInput })
const signPin = signer({ act: pinAct, capability: pinCapability, input: pinCommitInput })
const signPollClose = signer({ act: pollCloseAct, capability: pollCloseCapability, input: pollCloseCommitInput })

const grants = {
  publicKey,
  cases: [
    ...grantCases("", signSend, commitInput, request),
    ...grantCases("reply-", signReply, replyCommitInput, replyRequest),
    ...grantCases("edit-", signEdit, editCommitInput, editRequest),
    ...grantCases("delete-", signDelete, deleteCommitInput, deleteRequest),
    ...grantCases("schedule-", signSchedule, scheduleCommitInput, scheduleRequest),
    ...grantCases("poll-", signPoll, pollCommitInput, pollRequest),
    ...grantCases("invite-", signInvite, inviteCommitInput, inviteRequest),
    ...grantCases("react-", signReact, reactCommitInput, reactRequest),
    ...grantCases("forward-", signForward, forwardCommitInput, forwardRequest),
    ...grantCases("pin-", signPin, pinCommitInput, pinRequest),
    ...grantCases("poll-close-", signPollClose, pollCloseCommitInput, pollCloseRequest),
  ],
}

const fixture = {
  plugin: packageName,
  accounts: {
    real: false,
    aliases,
    required: { method: "probe", code: "ACCOUNT_REQUIRED" },
    unknown: { method: "probe", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" },
    cursors: [{ method: "events_list", account, other: "personal", code: cursorCode }],
  },
  probe,
  accounts_list: accountsList,
  scheduled_list: { account, input: scheduledListInput, answer: scheduledListAnswer },
  poll_read: { account, input: pollReadInput, answer: pollReadAnswer },
  file_read: { account, input: fileReadInput, answer: fileReadAnswer },
  probe_refusal: { account: "work", refuses: refusal },
  events: { emitted: ["changed"], status },
  sources,
  actions: [
    {
      id: "telegram.send",
      preview: { answer: preview },
      commit: { answer: commit },
    },
    {
      id: "telegram.reply",
      preview: { answer: replyPreview },
      commit: { answer: replyCommit },
    },
    {
      id: "telegram.edit",
      preview: { answer: editPreview },
      commit: { answer: editCommit },
    },
    {
      id: "telegram.delete",
      preview: { answer: deletePreview },
      commit: { answer: deleteCommit },
    },
    {
      id: "telegram.mark-read",
      preview: { answer: markReadPreview },
      commit: { answer: markReadCommit },
    },
    {
      id: "telegram.draft",
      preview: { answer: draftPreview },
      commit: { answer: draftCommit },
    },
    {
      id: "telegram.note",
      preview: { answer: notePreview },
      commit: { answer: noteCommit },
    },
    {
      id: "telegram.react",
      preview: { answer: reactPreview },
      commit: { answer: reactCommit },
    },
    {
      id: "telegram.schedule",
      preview: { answer: schedulePreview },
      commit: { answer: scheduleCommit },
      undo: {
        action: "telegram.schedule-cancel",
        observer: "scheduled_list",
        input: { chat: workSupergroup, account },
        before: scheduleBefore,
        after: scheduleAfter,
        restored: scheduleRestored,
      },
    },
    {
      id: "telegram.schedule-cancel",
      preview: { answer: cancelPreview },
      commit: { answer: cancelCommit },
    },
    {
      id: "telegram.poll",
      preview: { answer: pollPreview },
      commit: { answer: pollCommit },
    },
    {
      id: "telegram.invite",
      preview: { answer: invitePreview },
      commit: { answer: inviteCommit },
    },
    {
      id: "telegram.forward",
      preview: { answer: forwardPreview },
      commit: { answer: forwardCommit },
    },
    {
      id: "telegram.pin",
      preview: { answer: pinPreview },
      commit: { answer: pinCommit },
    },
    {
      id: "telegram.unpin",
      preview: { answer: unpinPreview },
      commit: { answer: unpinCommit },
    },
    {
      id: "telegram.archive",
      preview: { answer: archivePreview },
      commit: { answer: archiveCommit },
    },
    {
      id: "telegram.poll-close",
      preview: { answer: pollClosePreview },
      commit: { answer: pollCloseCommit },
    },
    {
      id: "telegram.file-export",
      preview: { answer: fileExportPreview },
      commit: { answer: fileExportCommit },
    },
  ],
  grants,
  rpc: {
    inputs: {
      plan_send: sendInput,
      plan_reply: replyInput,
      plan_edit: editInput,
      plan_delete: deleteInput,
      plan_mark_read: markReadInput,
      plan_draft: draftInput,
      plan_note: noteInput,
      plan_react: reactInput,
      plan_schedule: scheduleInput,
      plan_schedule_cancel: cancelInput,
      plan_poll: pollInput,
      plan_invite: inviteInput,
      plan_forward: forwardInput,
      plan_pin: pinInput,
      plan_unpin: unpinInput,
      plan_archive: archiveInput,
      plan_poll_close: pollCloseInput,
      plan_file_export: fileExportInput,
      file_read: fileReadInput,
    },
    calls: rpcCalls,
  },
  namespace: manifest.plugin.summary,
}

mkdirSync("fixtures", { recursive: true })
writeFileSync("fixtures/conformance.json", `${JSON.stringify(fixture, null, 2)}\n`)
console.log(`recorded fixtures/conformance.json for ${packageName}`)
