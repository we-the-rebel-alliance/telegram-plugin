import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { accountName, accountsOf } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { checkManifest, manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { methodEntries } from "@we-the-rebel-alliance/plugin-contract/register"
import { ARCHIVE_INPUT, ARCHIVE_OUTPUT } from "../../src/handlers/archive.ts"
import { DELETE_INPUT, DELETE_OUTPUT } from "../../src/handlers/delete.ts"
import { DRAFT_INPUT, DRAFT_OUTPUT } from "../../src/handlers/draft.ts"
import { EDIT_INPUT, EDIT_OUTPUT } from "../../src/handlers/edit.ts"
import { FILE_EXPORT_INPUT, FILE_EXPORT_OUTPUT } from "../../src/handlers/file-export.ts"
import { FORWARD_INPUT, FORWARD_OUTPUT } from "../../src/handlers/forward.ts"
import { handlersFor } from "../../src/handlers/index.ts"
import { INVITE_INPUT, INVITE_OUTPUT } from "../../src/handlers/invite.ts"
import { MARK_READ_INPUT, MARK_READ_OUTPUT } from "../../src/handlers/mark-read.ts"
import { NOTE_INPUT, NOTE_OUTPUT } from "../../src/handlers/note.ts"
import { PIN_INPUT, PIN_OUTPUT } from "../../src/handlers/pin.ts"
import { POLL_CLOSE_INPUT, POLL_CLOSE_OUTPUT } from "../../src/handlers/poll-close.ts"
import { POLL_INPUT, POLL_OUTPUT } from "../../src/handlers/poll.ts"
import { REACT_INPUT, REACT_OUTPUT } from "../../src/handlers/react.ts"
import { REPLY_ACTION_INPUT, REPLY_INPUT, REPLY_OUTPUT } from "../../src/handlers/reply.ts"
import { SCHEDULE_CANCEL_INPUT, SCHEDULE_CANCEL_OUTPUT } from "../../src/handlers/schedule-cancel.ts"
import { SCHEDULE_INPUT, SCHEDULE_OUTPUT } from "../../src/handlers/schedule.ts"
import { SEND_INPUT, SEND_OUTPUT } from "../../src/handlers/send.ts"
import { UNPIN_INPUT, UNPIN_OUTPUT } from "../../src/handlers/unpin.ts"
import { manifest, packageName, version } from "../../src/manifest.ts"
import { fakeTelegram } from "../support/fake.ts"
import { runtimeFor } from "../support/handlers.ts"

test("the package is named for its repository, and the manifest keeps the plugin id", () => {
  assert.equal(manifest.plugin.name, "telegram")
  assert.equal(packageName, "@we-the-rebel-alliance/telegram-plugin")
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
  assert.equal(version, pkg.version)
  assert.equal(checkManifest(manifest).ok, true)
  assert.match(manifestHash(manifest), /^sha256:[0-9a-f]{64}$/)
  assert.equal(manifest.plugin.vendor.domain, "telegram.org")
})

test("accounts are held through one OpenCode integration per alias", () => {
  assert.equal(manifest.accounts?.via, "integration")
  assert.equal(manifest.accounts?.owner, "telegram")
  const plan = accountsOf(manifest, { accounts: { work: {}, personal: {} } })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.deepEqual(
    plan.value.accounts.map((account) => account.alias),
    ["work", "personal"],
  )
  assert.equal(accountName(manifest.plugin.name, "default"), "telegram")
  assert.equal(accountName(manifest.plugin.name, "work"), "telegram-work")
  assert.equal(accountName(manifest.plugin.name, "personal"), "telegram-personal")

  const options = manifest.options as {
    readonly properties?: Record<
      string,
      {
        readonly additionalProperties?: {
          readonly properties?: Record<string, Record<string, unknown>>
          readonly additionalProperties?: unknown
        }
      }
    >
  }
  const profile = options.properties?.accounts?.additionalProperties
  assert.ok(profile !== undefined)
  assert.equal(profile.additionalProperties, false)
  assert.deepEqual(Object.keys(profile.properties ?? {}).sort(), ["access", "attribution"])
  assert.deepEqual(profile.properties?.["access"]?.["enum"], ["read", "write"])
  assert.equal(profile.properties?.["access"]?.["default"], "write")
  assert.equal(profile.properties?.["attribution"]?.["type"], "boolean")
  assert.equal(profile.properties?.["attribution"]?.["default"], true)
})

test("the manifest declares the eighteen read methods, file_read and the eighteen plans and commits with their operations", () => {
  assert.deepEqual(Object.keys(manifest.methods).sort(), [
    "accounts_list",
    "chat_read",
    "chats_list",
    "chats_snapshot",
    "commit_archive",
    "commit_delete",
    "commit_draft",
    "commit_edit",
    "commit_file_export",
    "commit_forward",
    "commit_invite",
    "commit_mark_read",
    "commit_note",
    "commit_pin",
    "commit_poll",
    "commit_poll_close",
    "commit_react",
    "commit_reply",
    "commit_schedule",
    "commit_schedule_cancel",
    "commit_send",
    "commit_unpin",
    "direct_list",
    "events_list",
    "file_read",
    "folders_list",
    "folders_snapshot",
    "inbox_snapshot",
    "mentions_list",
    "plan_archive",
    "plan_delete",
    "plan_draft",
    "plan_edit",
    "plan_file_export",
    "plan_forward",
    "plan_invite",
    "plan_mark_read",
    "plan_note",
    "plan_pin",
    "plan_poll",
    "plan_poll_close",
    "plan_react",
    "plan_reply",
    "plan_schedule",
    "plan_schedule_cancel",
    "plan_send",
    "plan_unpin",
    "poll_read",
    "probe",
    "saved_list",
    "scheduled_list",
    "scheduled_snapshot",
    "search",
    "status",
    "thread_read",
  ])
  const expected = {
    status: { accounts: "none", operations: ["account.read"] },
    accounts_list: { accounts: "none", operations: ["account.read"] },
    probe: { accounts: "optional", operations: ["account.read"] },
    chats_list: { accounts: "optional", operations: ["chats.list"] },
    folders_list: { accounts: "optional", operations: ["folders.list"] },
    chat_read: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    search: { accounts: "optional", operations: ["account.read", "chats.list", "messages.search"] },
    thread_read: { accounts: "optional", operations: ["account.read", "chats.list", "folders.list", "messages.read"] },
    events_list: { accounts: "optional", operations: ["account.read", "chats.list", "folders.list", "messages.read"] },
    direct_list: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    mentions_list: { accounts: "optional", operations: ["account.read", "messages.mentions"] },
    saved_list: { accounts: "optional", operations: ["account.read", "messages.read"] },
    chats_snapshot: { accounts: "optional", operations: ["account.read", "chats.list"] },
    inbox_snapshot: { accounts: "optional", operations: ["account.read", "chats.list"] },
    folders_snapshot: { accounts: "optional", operations: ["account.read", "folders.list"] },
    scheduled_snapshot: { accounts: "optional", operations: ["account.read", "chats.list", "scheduled.read"] },
    plan_send: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_reply: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_edit: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_delete: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_mark_read: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_draft: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_note: { accounts: "optional", operations: ["account.read"] },
    plan_react: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_schedule: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_schedule_cancel: { accounts: "optional", operations: ["account.read", "chats.list", "scheduled.read"] },
    scheduled_list: { accounts: "optional", operations: ["account.read", "chats.list", "scheduled.read"] },
    plan_poll: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_invite: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_forward: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_pin: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_unpin: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_archive: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_poll_close: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read", "polls.read"] },
    plan_file_export: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    poll_read: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read", "polls.read"] },
  } as const
  for (const [name, entry] of Object.entries(expected)) {
    assert.equal(manifest.methods[name]?.class, "read", name)
    assert.equal(manifest.methods[name]?.accounts, entry.accounts, name)
    assert.deepEqual(manifest.methods[name]?.operations, entry.operations, name)
  }
  for (const planName of [
    "plan_send",
    "plan_reply",
    "plan_edit",
    "plan_delete",
    "plan_mark_read",
    "plan_draft",
    "plan_note",
    "plan_react",
    "plan_schedule",
    "plan_schedule_cancel",
    "plan_poll",
    "plan_invite",
    "plan_forward",
    "plan_pin",
    "plan_unpin",
    "plan_archive",
    "plan_poll_close",
    "plan_file_export",
  ] as const) {
    assert.equal(manifest.methods[planName]?.plans, true, planName)
  }
  for (const [method, plan] of [["commit_send", "plan_send"], ["commit_reply", "plan_reply"]] as const) {
    assert.equal(manifest.methods[method]?.class, "send", method)
    assert.equal(manifest.methods[method]?.accounts, "optional", method)
    assert.equal(manifest.methods[method]?.commits, plan, method)
    assert.equal(manifest.methods[method]?.effect, "ask", method)
    assert.deepEqual(
      manifest.methods[method]?.operations,
      ["account.read", "messages.send"],
      method,
    )
  }
  assert.equal(manifest.methods.commit_forward?.class, "send")
  assert.equal(manifest.methods.commit_forward?.commits, "plan_forward")
  assert.equal(manifest.methods.commit_forward?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_forward?.operations, ["account.read", "messages.read", "messages.send"])
  assert.equal(manifest.methods.commit_edit?.class, "send")
  assert.equal(manifest.methods.commit_edit?.accounts, "optional")
  assert.equal(manifest.methods.commit_edit?.commits, "plan_edit")
  assert.equal(manifest.methods.commit_edit?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_edit?.operations, ["account.read", "messages.read", "messages.edit"])
  assert.equal(manifest.methods.commit_schedule?.class, "send")
  assert.equal(manifest.methods.commit_schedule?.accounts, "optional")
  assert.equal(manifest.methods.commit_schedule?.commits, "plan_schedule")
  assert.equal(manifest.methods.commit_schedule?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_schedule?.operations, ["account.read", "messages.schedule"])
  assert.equal(manifest.methods.commit_poll?.class, "send")
  assert.equal(manifest.methods.commit_poll?.accounts, "optional")
  assert.equal(manifest.methods.commit_poll?.commits, "plan_poll")
  assert.equal(manifest.methods.commit_poll?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_poll?.operations, ["account.read", "polls.create"])
  assert.equal(manifest.methods.commit_delete?.class, "delete")
  assert.equal(manifest.methods.commit_delete?.accounts, "optional")
  assert.equal(manifest.methods.commit_delete?.commits, "plan_delete")
  assert.equal(manifest.methods.commit_delete?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_delete?.operations, ["account.read", "messages.read", "messages.delete"])
  for (const [method, plan, operations] of [
    ["commit_mark_read", "plan_mark_read", ["account.read", "chats.mark_read"]],
    ["commit_draft", "plan_draft", ["account.read", "drafts.save"]],
    ["commit_note", "plan_note", ["account.read", "messages.send"]],
    ["commit_react", "plan_react", ["account.read", "messages.react"]],
    ["commit_schedule_cancel", "plan_schedule_cancel", ["account.read", "scheduled.read", "scheduled.cancel"]],
    ["commit_pin", "plan_pin", ["account.read", "messages.pin"]],
    ["commit_unpin", "plan_unpin", ["account.read", "messages.pin"]],
    ["commit_archive", "plan_archive", ["account.read", "chats.archive"]],
    ["commit_poll_close", "plan_poll_close", ["account.read", "messages.read", "polls.close"]],
  ] as const) {
    assert.equal(manifest.methods[method]?.class, "write", method)
    assert.equal(manifest.methods[method]?.accounts, "optional", method)
    assert.equal(manifest.methods[method]?.commits, plan, method)
    assert.equal(manifest.methods[method]?.effect, "ask", method)
    assert.deepEqual(manifest.methods[method]?.operations, operations, method)
  }
  assert.equal(manifest.methods.commit_invite?.class, "share")
  assert.equal(manifest.methods.commit_invite?.accounts, "optional")
  assert.equal(manifest.methods.commit_invite?.commits, "plan_invite")
  assert.equal(manifest.methods.commit_invite?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_invite?.operations, ["account.read", "chats.list", "members.invite"])
  assert.equal(manifest.methods.commit_file_export?.class, "export")
  assert.equal(manifest.methods.commit_file_export?.accounts, "optional")
  assert.equal(manifest.methods.commit_file_export?.commits, "plan_file_export")
  assert.equal(manifest.methods.commit_file_export?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_file_export?.operations, ["account.read", "chats.list", "messages.read", "files.read"])
  for (const name of [
    "chat_read",
    "search",
    "thread_read",
    "scheduled_list",
    "poll_read",
    "direct_list",
    "mentions_list",
    "saved_list",
    "chats_snapshot",
    "inbox_snapshot",
    "folders_snapshot",
    "scheduled_snapshot",
  ] as const) {
    assert.equal(manifest.methods[name]?.effect, undefined, name)
  }
  assert.equal(manifest.methods.events_list?.effect, undefined)
  assert.equal(manifest.methods.file_read?.class, "export")
  assert.equal(manifest.methods.file_read?.accounts, "optional")
  assert.equal(manifest.methods.file_read?.effect, "ask")
  assert.deepEqual(manifest.methods.file_read?.operations, ["account.read", "chats.list", "messages.read", "files.read"])
  assert.deepEqual(
    manifest.sources.map((source) => source.id),
    [
      "telegram.chats",
      "telegram.direct",
      "telegram.mentions",
      "telegram.saved",
      "telegram.chats.list",
      "telegram.inbox",
      "telegram.folders",
      "telegram.scheduled",
    ],
  )
  for (const source of manifest.sources) {
    if (source.kind === "events" || source.id === "telegram.inbox") {
      assert.deepEqual(source.urlHosts, ["t.me"], `${source.id} urlHosts`)
    }
  }
  assert.deepEqual(
    manifest.actions.map((entry) => entry.id),
    [
      "telegram.send",
      "telegram.reply",
      "telegram.edit",
      "telegram.delete",
      "telegram.mark-read",
      "telegram.draft",
      "telegram.note",
      "telegram.react",
      "telegram.schedule",
      "telegram.schedule-cancel",
      "telegram.poll",
      "telegram.invite",
      "telegram.forward",
      "telegram.pin",
      "telegram.unpin",
      "telegram.archive",
      "telegram.poll-close",
      "telegram.file-export",
    ],
  )
  const send = manifest.actions[0]
  const reply = manifest.actions[1]
  const edit = manifest.actions[2]
  const del = manifest.actions[3]
  const markRead = manifest.actions[4]
  const draft = manifest.actions[5]
  const note = manifest.actions[6]
  const react = manifest.actions[7]
  const schedule = manifest.actions[8]
  const scheduleCancel = manifest.actions[9]
  const poll = manifest.actions[10]
  const invite = manifest.actions[11]
  assert.ok(
    send !== undefined &&
      reply !== undefined &&
      edit !== undefined &&
      del !== undefined &&
      markRead !== undefined &&
      draft !== undefined &&
      note !== undefined &&
      react !== undefined &&
      schedule !== undefined &&
      scheduleCancel !== undefined &&
      poll !== undefined &&
      invite !== undefined,
  )
  assert.deepEqual(send.input, SEND_INPUT, "the send action's input is the preview's own schema")
  assert.deepEqual(send.output, SEND_OUTPUT, "the send action's output is the commit's own schema")
  assert.equal(send.title, "Send a message")
  assert.equal(send.reversible, false)
  assert.deepEqual(send.effects, ["notify"])
  assert.equal(send.preview, "plan_send")
  assert.equal(send.commit, "commit_send")
  assert.deepEqual(reply.input, REPLY_ACTION_INPUT, "the reply action's input is the preview's own schema with the account")
  assert.deepEqual(reply.output, REPLY_OUTPUT, "the reply action's output is the commit's own schema")
  assert.deepEqual(REPLY_INPUT["required"], ["text"], "the reply input requires only text")
  const replyProperties = REPLY_INPUT["properties"] as Record<string, unknown>
  assert.equal(Object.hasOwn(replyProperties, "external_id"), true, "the reply input has external_id")
  assert.equal(reply.title, "Reply to a message")
  assert.equal(reply.reversible, false)
  assert.deepEqual(reply.effects, ["notify"])
  assert.equal(reply.preview, "plan_reply")
  assert.equal(reply.commit, "commit_reply")
  assert.deepEqual(edit.input, EDIT_INPUT, "the edit action's input is the preview's own schema")
  assert.deepEqual(edit.output, EDIT_OUTPUT, "the edit action's output is the commit's own schema")
  assert.equal(edit.title, "Edit a message")
  assert.equal(edit.reversible, false)
  assert.deepEqual(edit.effects, ["notify"])
  assert.equal(edit.preview, "plan_edit")
  assert.equal(edit.commit, "commit_edit")
  assert.deepEqual(del.input, DELETE_INPUT, "the delete action's input is the preview's own schema")
  assert.deepEqual(del.output, DELETE_OUTPUT, "the delete action's output is the commit's own schema")
  assert.equal(del.title, "Delete a message")
  assert.equal(del.reversible, false)
  assert.deepEqual(del.effects, ["notify","irreversible"])
  assert.equal(del.preview, "plan_delete")
  assert.equal(del.commit, "commit_delete")
  assert.deepEqual(markRead.input, MARK_READ_INPUT, "the mark_read action's input is the preview's own schema")
  assert.deepEqual(markRead.output, MARK_READ_OUTPUT, "the mark_read action's output is the commit's own schema")
  assert.equal(markRead.title, "Mark a chat read")
  assert.equal(markRead.reversible, false)
  assert.deepEqual(markRead.effects, ["local"])
  assert.equal(markRead.preview, "plan_mark_read")
  assert.equal(markRead.commit, "commit_mark_read")
  assert.deepEqual(draft.input, DRAFT_INPUT, "the draft action's input is the preview's own schema")
  assert.deepEqual(draft.output, DRAFT_OUTPUT, "the draft action's output is the commit's own schema")
  assert.equal(draft.title, "Save a draft")
  assert.equal(draft.reversible, false)
  assert.deepEqual(draft.effects, ["local"])
  assert.equal(draft.preview, "plan_draft")
  assert.equal(draft.commit, "commit_draft")
  assert.deepEqual(note.input, NOTE_INPUT, "the note action's input is the preview's own schema")
  assert.deepEqual(note.output, NOTE_OUTPUT, "the note action's output is the commit's own schema")
  assert.equal(note.title, "Write a note to Saved Messages")
  assert.equal(note.reversible, false)
  assert.deepEqual(note.effects, ["local"])
  assert.equal(note.preview, "plan_note")
  assert.equal(note.commit, "commit_note")
  assert.deepEqual(react.input, REACT_INPUT, "the react action's input is the preview's own schema")
  assert.deepEqual(react.output, REACT_OUTPUT, "the react action's output is the commit's own schema")
  assert.equal(react.title, "Add or remove a reaction")
  assert.equal(react.reversible, false)
  assert.deepEqual(react.effects, ["notify"])
  assert.equal(react.preview, "plan_react")
  assert.equal(react.commit, "commit_react")
  assert.deepEqual(schedule.input, SCHEDULE_INPUT, "the schedule action's input is the preview's own schema")
  assert.deepEqual(schedule.output, SCHEDULE_OUTPUT, "the schedule action's output is the commit's own schema")
  assert.equal(schedule.title, "Schedule a message")
  assert.equal(schedule.reversible, true)
  assert.equal(schedule.undo, "telegram.schedule-cancel")
  assert.deepEqual(schedule.effects, ["notify"])
  assert.equal(schedule.preview, "plan_schedule")
  assert.equal(schedule.commit, "commit_schedule")
  assert.deepEqual(scheduleCancel.input, SCHEDULE_CANCEL_INPUT, "the schedule cancel action's input is the preview's own schema")
  assert.deepEqual(scheduleCancel.output, SCHEDULE_CANCEL_OUTPUT, "the schedule cancel action's output is the commit's own schema")
  assert.equal(scheduleCancel.title, "Cancel a scheduled message")
  assert.equal(scheduleCancel.reversible, false)
  assert.deepEqual(scheduleCancel.effects, ["local"])
  assert.equal(scheduleCancel.preview, "plan_schedule_cancel")
  assert.equal(scheduleCancel.commit, "commit_schedule_cancel")
  assert.deepEqual(poll.input, POLL_INPUT, "the poll action's input is the preview's own schema")
  assert.deepEqual(poll.output, POLL_OUTPUT, "the poll action's output is the commit's own schema")
  assert.equal(poll.title, "Create a poll")
  assert.equal(poll.reversible, false)
  assert.deepEqual(poll.effects, ["notify"])
  assert.equal(poll.preview, "plan_poll")
  assert.equal(poll.commit, "commit_poll")
  assert.deepEqual(invite.input, INVITE_INPUT, "the invite action's input is the preview's own schema")
  assert.deepEqual(invite.output, INVITE_OUTPUT, "the invite action's output is the commit's own schema")
  assert.equal(invite.title, "Invite a person to a group")
  assert.equal(invite.reversible, false)
  assert.deepEqual(invite.effects, ["notify"])
  assert.equal(invite.preview, "plan_invite")
  assert.equal(invite.commit, "commit_invite")
  const forward = manifest.actions[12]
  const pin = manifest.actions[13]
  const unpin = manifest.actions[14]
  const archive = manifest.actions[15]
  const pollClose = manifest.actions[16]
  const fileExport = manifest.actions[17]
  assert.ok(forward && pin && unpin && archive && pollClose && fileExport)
  assert.deepEqual(forward.input, FORWARD_INPUT)
  assert.deepEqual(forward.output, FORWARD_OUTPUT)
  assert.deepEqual(pin.input, PIN_INPUT)
  assert.deepEqual(pin.output, PIN_OUTPUT)
  assert.deepEqual(unpin.input, UNPIN_INPUT)
  assert.deepEqual(unpin.output, UNPIN_OUTPUT)
  assert.deepEqual(archive.input, ARCHIVE_INPUT)
  assert.deepEqual(archive.output, ARCHIVE_OUTPUT)
  assert.deepEqual(pollClose.input, POLL_CLOSE_INPUT)
  assert.deepEqual(pollClose.output, POLL_CLOSE_OUTPUT)
  assert.deepEqual(fileExport.input, FILE_EXPORT_INPUT)
  assert.deepEqual(fileExport.output, FILE_EXPORT_OUTPUT)
  assert.deepEqual(manifest.events, { changed: {} })
})

test("no method votes, joins, leaves or creates a group, and the port members are pinned", () => {
  const fake = fakeTelegram()
  const portKeys = Object.keys(fake).sort()
  assert.deepEqual(portKeys, [
    "archive",
    "arrive",
    "calls",
    "cancelScheduled",
    "chat",
    "chats",
    "closePoll",
    "createPoll",
    "download",
    "edit",
    "folderChats",
    "folders",
    "forward",
    "history",
    "invite",
    "markRead",
    "mentions",
    "message",
    "newer",
    "pin",
    "poll",
    "react",
    "remove",
    "saveDraft",
    "schedule",
    "scheduled",
    "search",
    "send",
    "sendFiles",
    "setFolderChats",
    "thread",
    "unpin",
    "user",
    "watch",
    "withSession",
  ])
  const groupCreation = /create_group|createGroup|createChat|create_chat/i
  for (const name of [...Object.keys(manifest.methods), ...Object.keys(handlersFor(runtimeFor())), ...portKeys]) {
    const lower = name.toLowerCase()
    assert.equal(lower.includes("vote"), false, name)
    assert.equal(lower.includes("join"), false, name)
    assert.equal(lower.includes("leave"), false, name)
    assert.equal(groupCreation.test(name), false, name)
  }
})

test("the manifest and the handler table declare the same methods", () => {
  const runtime = runtimeFor()
  const entries = methodEntries(manifest, handlersFor(runtime))
  assert.deepEqual(
    entries.map((entry) => entry.name).sort(),
    Object.keys(manifest.methods).sort(),
  )
})
