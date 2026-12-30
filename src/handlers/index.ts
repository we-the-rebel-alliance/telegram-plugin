/**
 * The handler table: one entry per method the manifest declares, by the method's name.
 *
 * A handler says what one method looks like and does the work; `register` adds the account selector, the doors, the
 * permission assertions and the answer checks. The Telegram port is the only layer that talks to Telegram, and every
 * handler holds the port only after it is wrapped by the login-code guard.
 */
import type { AccountProfile, AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { HandlerTable, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { Nudges } from "../nudges.ts"
import { runWithSessionID } from "../registration.ts"
import type { TelegramPort } from "../provider/port.ts"
import { withLoginCodeGuard } from "../provider/guard.ts"
import { accountsHandler } from "./accounts.ts"
import { commitArchiveHandler, planArchiveHandler } from "./archive.ts"
import { chatReadHandler } from "./chat-read.ts"
import { chatsListHandler } from "./chats-list.ts"
import { chatsSnapshotHandler } from "./chats-snapshot.ts"
import { commitDeleteHandler, planDeleteHandler } from "./delete.ts"
import { directListHandler } from "./direct-list.ts"
import { commitDraftHandler, planDraftHandler } from "./draft.ts"
import { commitEditHandler, planEditHandler } from "./edit.ts"
import { eventsListHandler } from "./events-list.ts"
import { commitFileExportHandler, planFileExportHandler } from "./file-export.ts"
import { fileReadHandler } from "./file-read.ts"
import { foldersListHandler } from "./folders-list.ts"
import { foldersSnapshotHandler } from "./folders-snapshot.ts"
import { commitForwardHandler, planForwardHandler } from "./forward.ts"
import { inboxSnapshotHandler } from "./inbox-snapshot.ts"
import { commitInviteHandler, planInviteHandler } from "./invite.ts"
import { commitMarkReadHandler, planMarkReadHandler } from "./mark-read.ts"
import { mentionsListHandler } from "./mentions-list.ts"
import { commitNoteHandler, planNoteHandler } from "./note.ts"
import { commitPinHandler, planPinHandler } from "./pin.ts"
import { commitPollCloseHandler, planPollCloseHandler } from "./poll-close.ts"
import { commitPollHandler, planPollHandler } from "./poll.ts"
import { pollReadHandler } from "./poll-read.ts"
import { probeHandler } from "./probe.ts"
import { commitReactHandler, planReactHandler } from "./react.ts"
import { commitReplyHandler, planReplyHandler } from "./reply.ts"
import { savedListHandler } from "./saved-list.ts"
import { commitScheduleCancelHandler, planScheduleCancelHandler } from "./schedule-cancel.ts"
import { commitScheduleHandler, planScheduleHandler } from "./schedule.ts"
import { scheduledListHandler } from "./scheduled-list.ts"
import { scheduledSnapshotHandler } from "./scheduled-snapshot.ts"
import { searchHandler } from "./search.ts"
import { commitSendHandler, planSendHandler } from "./send.ts"
import { statusHandler } from "./status.ts"
import { threadReadHandler } from "./thread-read.ts"
import { commitUnpinHandler, planUnpinHandler } from "./unpin.ts"

/** The plugin state the handlers read, built once in `setup`. Nothing here changes after `register` returns. */
export interface HandlerRuntime {
  /** The validated manifest: status and the answer shapes come from it. */
  readonly manifest: Manifest
  /** The package version, which `status` reports. */
  readonly version: string
  /** The OpenCode release the plugin runs on. */
  readonly hostVersion: string
  /** The accounts the options declare, in their order. */
  readonly accounts: readonly AccountProfile[]
  readonly provider: TelegramPort
  /** What registering the accounts could not do, for `status.nextStep`, read at each status call when it is a function. */
  readonly problems: readonly string[] | (() => readonly string[])
  /** The account events, built once in `setup` so a state that repeats writes nothing. */
  readonly accountTelemetry: AccountTelemetry
  /** The clock in milliseconds for feed reads; `Date.now` when absent. */
  readonly now?: () => number
  /** The session's working folder: the folder OpenCode loaded the plugin for. File methods read and write only inside it. */
  readonly workingFolder?: string
  /** Chat ids the person explicitly allowed `events_list` to read without asking. */
  readonly eventsChats?: readonly string[]
  /** Folder ids the person explicitly allowed `events_list` to read without asking. */
  readonly eventsFolders?: readonly string[]
  /** Chat ids to exclude when `events_list` reads with no scope. */
  readonly eventsExcludeChats?: readonly string[]
}

function withSessionScope(table: HandlerTable): HandlerTable {
  return Object.fromEntries(
    Object.entries(table).map(([name, handler]) => [
      name,
      {
        ...handler,
        run(input, call) {
          return runWithSessionID(call.sessionID, () => handler.run(input, call))
        },
      } satisfies MethodHandler,
    ]),
  ) as HandlerTable
}

/** Every method's handler, with the guarded port observed by the message watch when nudges are given. */
export function handlersFor(runtime: HandlerRuntime, nudges?: Nudges): HandlerTable {
  const guardedPort = withLoginCodeGuard(runtime.provider)
  const provider = nudges === undefined ? guardedPort : nudges.observe(guardedPort)
  const guarded = { ...runtime, provider }
  return withSessionScope({
    status: statusHandler(guarded),
    accounts_list: accountsHandler(guarded),
    probe: probeHandler(guarded),
    chats_list: chatsListHandler(guarded),
    folders_list: foldersListHandler(guarded),
    chat_read: chatReadHandler(guarded),
    search: searchHandler(guarded),
    thread_read: threadReadHandler(guarded),
    events_list: eventsListHandler(guarded),
    direct_list: directListHandler(guarded),
    mentions_list: mentionsListHandler(guarded),
    saved_list: savedListHandler(guarded),
    chats_snapshot: chatsSnapshotHandler(guarded),
    inbox_snapshot: inboxSnapshotHandler(guarded),
    folders_snapshot: foldersSnapshotHandler(guarded),
    scheduled_snapshot: scheduledSnapshotHandler(guarded),
    plan_send: planSendHandler(guarded),
    commit_send: commitSendHandler(guarded),
    plan_reply: planReplyHandler(guarded),
    commit_reply: commitReplyHandler(guarded),
    plan_edit: planEditHandler(guarded),
    commit_edit: commitEditHandler(guarded),
    plan_delete: planDeleteHandler(guarded),
    commit_delete: commitDeleteHandler(guarded),
    plan_mark_read: planMarkReadHandler(guarded),
    commit_mark_read: commitMarkReadHandler(guarded),
    plan_draft: planDraftHandler(guarded),
    commit_draft: commitDraftHandler(guarded),
    plan_note: planNoteHandler(guarded),
    commit_note: commitNoteHandler(guarded),
    plan_react: planReactHandler(guarded),
    commit_react: commitReactHandler(guarded),
    plan_schedule: planScheduleHandler(guarded),
    commit_schedule: commitScheduleHandler(guarded),
    scheduled_list: scheduledListHandler(guarded),
    plan_schedule_cancel: planScheduleCancelHandler(guarded),
    commit_schedule_cancel: commitScheduleCancelHandler(guarded),
    plan_poll: planPollHandler(guarded),
    commit_poll: commitPollHandler(guarded),
    poll_read: pollReadHandler(guarded),
    file_read: fileReadHandler(guarded),
    plan_invite: planInviteHandler(guarded),
    commit_invite: commitInviteHandler(guarded),
    plan_forward: planForwardHandler(guarded),
    commit_forward: commitForwardHandler(guarded),
    plan_pin: planPinHandler(guarded),
    commit_pin: commitPinHandler(guarded),
    plan_unpin: planUnpinHandler(guarded),
    commit_unpin: commitUnpinHandler(guarded),
    plan_archive: planArchiveHandler(guarded),
    commit_archive: commitArchiveHandler(guarded),
    plan_poll_close: planPollCloseHandler(guarded),
    commit_poll_close: commitPollCloseHandler(guarded),
    plan_file_export: planFileExportHandler(guarded),
    commit_file_export: commitFileExportHandler(guarded),
  })
}
