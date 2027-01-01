// biome-ignore-all lint/complexity/noArguments: preserve the complete true positional argument list including extra arguments at every provider call
/**
 * The two synthetic Telegram accounts the tests and the conformance fixture use: `personal` and `work`.
 *
 * Every person, chat, folder and message is invented and has no phone number, login code, session or registration
 * value. The fake answers the Telegram port with fixed plain data and no network. It records every call it receives,
 * and reads never change its data, so unread counts stay true. The fake itself does not hide the service chat; the
 * login-code guard does.
 *
 * Telegram facts this fake follows, read on 15 December 2026; nothing here was checked against a live account:
 *
 * - Login codes arrive from the service notifications user, id 777000:
 *   https://core.telegram.org/api/auth and https://core.telegram.org/constructor/updateServiceNotification.
 * - A dialog carries `unread_count`, `unread_mentions_count` and `top_message`, and dialogs list by recency:
 *   https://core.telegram.org/constructor/dialog and https://core.telegram.org/method/messages.getDialogs.
 * - History answers newest first; `max_id` and `min_id` are strict bounds; a limit is typically 1 to 100:
 *   https://core.telegram.org/method/messages.getHistory and https://core.telegram.org/api/offsets. Within one chat
 *   messages are ordered by id; a date only finds a starting position, and every message with a higher id follows
 *   whatever its date. `newer` answers in ascending message id order, starts strictly after `afterId`, or at the first
 *   message by id dated at or after `since`. Only `messages.readHistory` and `channels.readHistory` mark a chat read,
 *   so a read through this port never changes an unread count.
 * - All private chats and basic groups of one account share one message id sequence; each supergroup and channel has
 *   its own: https://core.telegram.org/api/channel and https://core.telegram.org/api/updates. A message `date` is whole
 *   seconds.
 * - Search inside one chat takes a query, a sender, a date window and a thread id. Search across chats takes a query
 *   and a date window and has no sender filter: https://core.telegram.org/method/messages.search and
 *   https://core.telegram.org/method/messages.searchGlobal.
 * - A thread's id is the id of its top message. A reply carries `reply_to_msg_id` and `reply_to_top_id`. A forum
 *   topic's id is the id of the service message that created it; the General topic is id 1. A channel post's comments
 *   live in a linked discussion supergroup, as the thread of the post's copy there:
 *   https://core.telegram.org/api/threads, https://core.telegram.org/api/forum and
 *   https://core.telegram.org/api/discussion.
 * - A message that mentions the signed-in user carries `mentioned`: https://core.telegram.org/api/mentions.
 * - A folder is a dialog filter. Which chats it shows is decided by its peer lists (`include_peers`, `pinned_peers`,
 *   `exclude_peers`), its kind flags (`contacts`, `non_contacts`, `groups`, `broadcasts`, `bots`) and its state flags
 *   (`exclude_muted`, `exclude_read`, `exclude_archived`): https://core.telegram.org/api/folders and
 *   https://core.telegram.org/constructor/dialogFilter. A dialog filter has an integer id and a title of at most 12
 *   characters.
 * - `messages.getDialogFilters` lists the folders. The page names no method that lists the chats of a folder, so a
 *   client works the membership out from its own chat list. Membership can change at any time, also without the
 *   person's action (a chat leaves an `exclude_read` folder when it is read):
 *   https://core.telegram.org/method/messages.getDialogFilters.
 * - A dialog carries `top_message` and dialogs list by recency: https://core.telegram.org/constructor/dialog.
 * - Telegram pushes updates to a signed-in client over its connection: "Update events are sent to an authorized user
 *   into the last active connection." `updateNewMessage` announces a new incoming or outgoing message of a private
 *   chat or basic group; `updateNewChannelMessage` announces one of a channel or supergroup:
 *   https://core.telegram.org/api/updates.
 * - Updates arrive only while connected and may arrive out of order; a client fills a gap with
 *   `updates.getDifference`. The plugin does not depend on that: a missed note costs a consumer one later read, never
 *   data.
 * - Chat ids are one signed decimal string: a user id as it is, a basic group as `-<id>`, and a supergroup or channel
 *   as `-(1000000000000 + id)`: https://core.telegram.org/api/bots/ids. Usernames are `a-z`, `0-9` and `_`, compared
 *   without case: https://core.telegram.org/method/account.updateUsername. Saved Messages is the chat with oneself:
 *   https://core.telegram.org/api/saved-messages.
 * - A document has a MIME type, a size and attributes: a file name, voice, video, round video, sticker, animation. A
 *   photo has no file name and no MIME type. In an album each file is its own message:
 *   https://core.telegram.org/constructor/document and https://core.telegram.org/type/DocumentAttribute.
 * - `messages.sendMessage` takes a peer, the text, a client `random_id` ("Unique client message ID required to
 *   prevent message resending") and an optional `reply_to`, and answers updates that carry the new message's id and
 *   date: https://core.telegram.org/method/messages.sendMessage and https://core.telegram.org/api/updates.
 * - Its documented refusals include `CHAT_WRITE_FORBIDDEN` ("You can't write in this chat"), `CHAT_RESTRICTED`,
 *   `USER_BANNED_IN_CHANNEL`, `CHAT_ADMIN_REQUIRED`, `CHANNEL_PRIVATE`, `USER_IS_BLOCKED`, `PEER_ID_INVALID`,
 *   `MESSAGE_EMPTY`, `MESSAGE_TOO_LONG`, `REPLY_MESSAGE_ID_INVALID`, `TOPIC_CLOSED`, `TOPIC_DELETED` and
 *   `SLOWMODE_WAIT_%d`: https://core.telegram.org/method/messages.sendMessage.
 * - `messages.editMessage` takes a peer, the id of the message to edit and the new text, and answers `Updates`. Its
 *   listed refusals include `MESSAGE_AUTHOR_REQUIRED` (403), `MESSAGE_EDIT_TIME_EXPIRED` ("You can't edit this message
 *   anymore, too much time has passed since its creation."; the page gives no number), `MESSAGE_NOT_MODIFIED` (the new
 *   content is identical), `MESSAGE_ID_INVALID`, `MESSAGE_EMPTY`, `MESSAGE_TOO_LONG` and `CHAT_WRITE_FORBIDDEN`:
 *   https://core.telegram.org/method/messages.editMessage.
 * - A message carries `edit_date`, "Last edit date of this message", and `out`, "Is this an outgoing message":
 *   https://core.telegram.org/constructor/message. The page does not say whether a person's own channel post sets
 *   `out`, nor when `from_id` is absent.
 * - `messages.deleteMessages` takes a list of message ids and `revoke`, "Whether to delete messages for all participants
 *   of the chat". It answers `messages.AffectedMessages`. Listed refusals: `MESSAGE_DELETE_FORBIDDEN` ("You can't delete
 *   one of the messages you tried to delete, most likely because it is a service message.") and `MESSAGE_ID_INVALID`.
 *   The page does not say what happens for an id that does not exist:
 *   https://core.telegram.org/method/messages.deleteMessages.
 * - `channels.deleteMessages` deletes messages in a channel or supergroup and has no `revoke`. Listed refusals include
 *   `MESSAGE_DELETE_FORBIDDEN`, `MSG_ID_INVALID` and `CHAT_ADMIN_REQUIRED`:
 *   https://core.telegram.org/method/channels.deleteMessages.
 * - `messages.readHistory` "Marks message history as read." It takes a peer and `max_id`: "If a positive value is
 *   passed, only messages with identifiers less than or equal to the given one will be read". `channels.readHistory`
 *   does the same for a channel or supergroup: `max_id` is the "ID of message up to which messages should be marked as
 *   read". Neither page says that unread mentions are cleared; `messages.readMentions` is a separate method:
 *   https://core.telegram.org/method/messages.readHistory, https://core.telegram.org/method/channels.readHistory,
 *   https://core.telegram.org/method/messages.readMentions.
 * - `messages.saveDraft` will "Save a message draft associated to a chat." It takes a peer and the draft text and
 *   answers a Bool. Listed refusals include `CHAT_WRITE_FORBIDDEN` and `PEER_ID_INVALID`. "Message drafts in Telegram
 *   allow syncing the text typed into message fields between devices." "New drafts are automatically sent to all
 *   devices". The pages speak of "the peer-specific draft". The pages do not say a draft notifies anyone:
 *   https://core.telegram.org/method/messages.saveDraft, https://core.telegram.org/api/drafts.
 * - "Internally, the Saved Messages chat is simply the private chat with ourselves". "Sending (not forwarding from
 *   another dialog) new messages directly to ourselves will add them to a saved dialog entry with ourselves.":
 *   https://core.telegram.org/api/saved-messages.
 * - `messages.sendReaction` takes a peer, a message id and an optional list of reactions; it answers `Updates`.
 *   Listed refusals include `REACTION_INVALID` ("The specified reaction is invalid."), `REACTION_EMPTY`,
 *   `MESSAGE_ID_INVALID`, `MESSAGE_NOT_MODIFIED`, `REACTIONS_TOO_MANY`, `PREMIUM_ACCOUNT_REQUIRED` and
 *   `CHAT_WRITE_FORBIDDEN`. A reaction is a `reactionEmoji` (a normal emoji) or a `reactionCustomEmoji`. A chat's
 *   administrators choose which reactions it allows: all, some, or none (`chatReactionsAll`, `chatReactionsSome`,
 *   `chatReactionsNone`). "Message authors will receive an updateMessageReactions update when a user reacts to their
 *   message, if enabled". When a person adds reactions, "older reactions should be removed" to stay within the
 *   per-user limit; the pages give no number, and they do not describe how a person removes their own reaction:
 *   https://core.telegram.org/method/messages.sendReaction, https://core.telegram.org/api/reactions.
 *   The fake holds the heart with its emoji selector, and which form Telegram accepts was not checked, so the real adapter must settle it.
 * - To schedule a message, "simply provide a future UNIX timestamp in the `schedule_date` flag of messages.sendMessage
 *   or messages.sendMedia". "each PM, chat, supergroup and channel has its own schedule queue and ID sequence": a
 *   scheduled message's id is not an ordinary message id. "If the `schedule_date` is less than 10 seconds in the future,
 *   the message will be sent immediately." Only for a private chat with a user, a special timestamp means "when the
 *   user is online"; this plugin never passes it: https://core.telegram.org/api/scheduled-messages
 * - `messages.sendMessage` lists `SCHEDULE_DATE_TOO_LATE` ("You can't schedule a message this far in the future.") and
 *   `SCHEDULE_TOO_MUCH` ("There are too many scheduled messages."). The pages give no number for either:
 *   https://core.telegram.org/method/messages.sendMessage
 * - `messages.getScheduledHistory` takes a peer and a hash and answers the chat's scheduled messages. It has no offset
 *   and no limit. Listed refusals: `CHAT_ADMIN_REQUIRED`, `PEER_ID_INVALID`:
 *   https://core.telegram.org/method/messages.getScheduledHistory
 * - `messages.deleteScheduledMessages` takes a peer and a list of scheduled message ids and answers `Updates`. Listed
 *   refusals: `MESSAGE_DELETE_FORBIDDEN`, `PEER_ID_INVALID`, `CHANNEL_INVALID`. The page does not say what an id that
 *   is not in the queue answers: https://core.telegram.org/method/messages.deleteScheduledMessages
 * - When the time comes, Telegram sends a scheduled message as an ordinary message with a new ordinary id and takes it
 *   out of the queue. The fake never does this; no test waits for it.
 * - "To send a poll in a chat, call messages.sendMedia, providing an inputMediaPoll." A `poll` carries a question,
 *   "The possible answers (2-poll_answers_max)", and the flags `closed`, `public_voters` ("Whether cast votes are
 *   publicly visible to all users (non-anonymous poll)"), `multiple_choice` and `quiz`. The pages give no number for
 *   `poll_answers_max` and no length for the question or an answer. `messages.sendMedia` lists `POLL_ANSWERS_INVALID`,
 *   `POLL_ANSWER_INVALID`, `POLL_OPTION_DUPLICATE`, `POLL_QUESTION_INVALID` and `CHAT_SEND_POLL_FORBIDDEN` ("You can't
 *   send polls in this chat."). The pages do not say whether a private chat takes a poll:
 *   https://core.telegram.org/api/poll, https://core.telegram.org/constructor/poll,
 *   https://core.telegram.org/method/messages.sendMedia
 * - `messages.getPollResults` takes a peer and a message id and answers `Updates`. Listed refusals:
 *   `MESSAGE_ID_INVALID`, `PEER_ID_INVALID`. `pollResults` carries `results` (for each answer, `voters`: "How many users
 *   voted for this option") and `total_voters`; both may be absent (`min`, or `hide_results_until_close`: "Whether vote
 *   results are hidden from all participants until the poll is closed."):
 *   https://core.telegram.org/method/messages.getPollResults, https://core.telegram.org/constructor/pollResults,
 *   https://core.telegram.org/constructor/pollAnswerVoters
 * - Voting is `messages.sendVote`. This plugin never calls it and the port has no member for it.
 * - `messages.addChatUser` adds one user to a basic group; it takes `fwd_limit`, "Number of last messages to be
 *   forwarded". `channels.inviteToChannel` adds users to a supergroup or channel. Both answer `messages.InvitedUsers`,
 *   whose `missing_invitees` lists users who could not be added because of their privacy settings. Listed refusals
 *   include `CHAT_ADMIN_REQUIRED` ("You must be an admin in this chat to do this."), `CHAT_WRITE_FORBIDDEN`,
 *   `USER_PRIVACY_RESTRICTED` ("The user's privacy settings do not allow you to do this."), `USER_NOT_MUTUAL_CONTACT`,
 *   `USER_ALREADY_PARTICIPANT` ("The user is already in the group."; listed for basic groups only), `USERS_TOO_MUCH`,
 *   `USER_KICKED`, `USER_ID_INVALID`: https://core.telegram.org/method/messages.addChatUser,
 *   https://core.telegram.org/method/channels.inviteToChannel,
 *   https://core.telegram.org/constructor/messages.invitedUsers, https://core.telegram.org/api/invites
 * - `FLOOD_WAIT_X` means "A wait of X seconds is required"; the plugin reports the wait and never retries:
 *   https://core.telegram.org/api/errors.
 * - A text message holds at most 4096 characters. The pages read do not say how the length is counted, so the plugin
 *   counts UTF-16 code units (`text.length`), the stricter count.
 * - A username resolves to one peer or to nothing (`USERNAME_NOT_OCCUPIED`):
 *   https://core.telegram.org/method/contacts.resolveUsername.
 * - In a channel only its creator and administrators with the post right may post; in a group a person may be banned
 *   from sending (`send_messages` in the banned rights): https://core.telegram.org/constructor/channel and
 *   https://core.telegram.org/constructor/chatBannedRights.
 * - A reply names the message it answers in `reply_to_msg_id`:
 *   https://core.telegram.org/constructor/inputReplyToMessage.
 * - In a forum, a reply to a message inside a topic sets `reply_to_msg_id` to the message and `top_msg_id` to the topic
 *   id, "unless the topic is General or equal to the reply ID". A message with no topic goes to General, whose id is 1:
 *   https://core.telegram.org/api/forum.
 * - In a supergroup that is not a forum, replying to a message of a thread needs only `reply_to_msg_id`; the reply
 *   joins that thread: https://core.telegram.org/api/threads.
 * - Refusals for a reply include `REPLY_MESSAGE_ID_INVALID`, `TOPIC_CLOSED` and `TOPIC_DELETED`:
 *   https://core.telegram.org/method/messages.sendMessage.
 * - "Any file can be downloaded by calling upload.getFile." It takes a location, `offset` ("Number of bytes to be
 *   skipped") and `limit` ("Number of bytes to be returned"), so a client fetches a file in parts and can stop early.
 *   Listed refusals: `FILE_REFERENCE_EXPIRED`, `LOCATION_INVALID`, `OFFSET_INVALID`, `LIMIT_INVALID` and
 *   `FLOOD_PREMIUM_WAIT_%d` ("Please wait %d seconds before repeating the action"):
 *   https://core.telegram.org/method/upload.getFile and https://core.telegram.org/api/files
 * - A `document` carries `size`, `mime_type`, `dc_id` and `attributes`: https://core.telegram.org/constructor/document.
 *   A photo has no size of its own; it has `sizes`, and each `photoSize` has `w`, `h` and `size`:
 *   https://core.telegram.org/api/files
 * - The pages do not say that a declared size is always present or always equal to the bytes served, so the plugin
 *   checks the declared size first and counts the bytes it receives as well.
 * - A file is sent with `messages.sendMedia`, which takes a peer, the media, `message` (the "Caption"), `random_id`
 *   ("Random ID to avoid resending the same message.") and an optional `reply_to`, and answers `Updates`:
 *   https://core.telegram.org/method/messages.sendMedia
 * - Several files go as one media group with `messages.sendMultiMedia`: "maximum 10 per media group". It "allows
 *   grouping photos into albums and generic files (audio, documents) into media groups." Each file can carry "a custom
 *   per-file caption". Its listed refusals include `MULTI_MEDIA_TOO_LONG` ("Too many media files for album."),
 *   `MEDIA_EMPTY`, `MEDIA_INVALID`, `MEDIA_CAPTION_TOO_LONG` ("The caption is too long."),
 *   `CHAT_SEND_MEDIA_FORBIDDEN` ("You can't send media in this chat.") and `CHAT_WRITE_FORBIDDEN`:
 *   https://core.telegram.org/api/files and https://core.telegram.org/method/messages.sendMultiMedia
 * - `messages.sendMedia` also lists `CHAT_SEND_DOCS_FORBIDDEN` ("You can't send documents in this chat."),
 *   `FILE_PARTS_INVALID` and `FILE_PART_EMPTY` ("The file part sent is empty"):
 *   https://core.telegram.org/method/messages.sendMedia
 * - `inputMediaUploadedDocument` has `force_file`: "Force the media file to be uploaded as document", so the bytes
 *   arrive unchanged: https://core.telegram.org/constructor/inputMediaUploadedDocument
 * - A caption holds at most 1024 for an account without Premium: `caption_length_limit_default`, "The maximum UTF-8
 *   length of media captions sendable by non-Premium users". The page does not say how the length is counted, so the
 *   plugin counts UTF-8 bytes, the stricter count: https://core.telegram.org/api/config
 * - Telegram's own upload limit is far higher (`upload_max_fileparts_default` 4000 parts of 524288 bytes). The
 *   plugin's own limit is lower.
 * - In a media group each file is its own message (already above): https://core.telegram.org/api/files.
 */
import type {
  ChatKind,
  TelegramChat,
  TelegramFile,
  TelegramFolder,
  TelegramMessage,
  TelegramNote,
  TelegramPoll,
  TelegramPort,
  TelegramScheduled,
  TelegramSender,
  TelegramUser,
} from "../../src/provider/port.ts"
import {
  alreadyMember,
  badFiles,
  badOffset,
  badPoll,
  badReaction,
  cannotBeInvited,
  cannotCancel,
  cannotChange,
  cannotForward,
  cannotInvite,
  cannotPin,
  cannotPoll,
  cannotSendFiles,
  cannotWrite,
  fileTooLarge,
  needsSignIn,
  noChat,
  noFile,
  noMessage,
  noScheduled,
  noUser,
} from "../../src/provider/telegram.ts"

/** The synthetic user behind the `personal` account. */
export const PERSONAL_USER: TelegramUser = { id: "1000001", name: "Ana Example", username: "anaexample" }

/** The synthetic user behind the `work` account. */
export const WORK_USER: TelegramUser = { id: "1000002", name: "Bo Example" }

/** The login-code text the service chat carries. It is not a real login code. */
export const SERVICE_TEXT = "Login code: NOT-A-REAL-CODE"

/** A word the service chat message shares with ordinary fake messages. */
export const SHARED_WORD = "code"

/** The invented senders the fake messages name. */
const ANA: TelegramSender = { id: "1000001", name: "Ana Example", username: "anaexample" }
const BO: TelegramSender = { id: "1000002", name: "Bo Example" }
const KAI: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
const LEE: TelegramSender = { id: "2000104", name: "Lee Example", username: "lee_example" }
const SAM_ONE: TelegramSender = { id: "2000102", name: "Sam Example", username: "sam_one" }
const SAM_TWO: TelegramSender = { id: "2000103", name: "Sam Example", username: "sam_two" }
const REMINDER_BOT: TelegramSender = { id: "3000202", name: "Reminder Bot", username: "reminder_example_bot" }
const SERVICE: TelegramSender = { id: "777000", name: "Service Notices", username: "service_notices" }
const PRIYA: TelegramSender = { id: "2100101", name: "Priya Example", username: "priyaexample" }
/** A group sender with no private chat with the personal account. */
const MORGAN: TelegramSender = { id: "2000105", name: "Morgan Example" }

interface MessageExtra {
  readonly out?: boolean
  readonly replyToId?: number
  readonly threadId?: number
  readonly replies?: number
  readonly mentioned?: boolean
  readonly files?: readonly TelegramFile[]
}

/** One invented message with the required fields filled in. */
function message(chatId: string, id: number, date: number, from: TelegramSender | undefined, text: string, extra: MessageExtra = {}): TelegramMessage {
  return {
    chatId,
    id,
    date,
    out: extra.out ?? false,
    ...(from === undefined ? {} : { from }),
    text,
    ...(extra.replyToId === undefined ? {} : { replyToId: extra.replyToId }),
    ...(extra.threadId === undefined ? {} : { threadId: extra.threadId }),
    ...(extra.replies === undefined ? {} : { replies: extra.replies }),
    mentioned: extra.mentioned ?? false,
    files: extra.files ?? [],
  }
}

/** One chat with the required fields filled in. */
function chat(
  id: string,
  kind: ChatKind,
  title: string,
  unread: number,
  mentions: number,
  lastMessageAt: number | undefined,
  extra: { readonly username?: string; readonly members?: number; readonly forum?: boolean; readonly canSend?: boolean; readonly canSendFiles?: boolean; readonly canInvite?: boolean } = {},
): TelegramChat {
  return {
    id,
    kind,
    title,
    ...(extra.username === undefined ? {} : { username: extra.username }),
    unread,
    mentions,
    ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
    ...(extra.members === undefined ? {} : { members: extra.members }),
    ...(extra.forum === undefined ? {} : { forum: extra.forum }),
    ...(extra.canSend === undefined ? {} : { canSend: extra.canSend }),
    ...(extra.canSendFiles === undefined ? {} : { canSendFiles: extra.canSendFiles }),
    ...(extra.canInvite === undefined ? {} : { canInvite: extra.canInvite }),
  }
}

/** One account's invented data. */
export interface FakeAccountData {
  readonly user: TelegramUser
  readonly chats: readonly TelegramChat[]
  readonly messages: Readonly<Record<string, readonly TelegramMessage[]>>
  readonly folders: readonly TelegramFolder[]
  /** Each folder id mapped to the chat ids the folder shows; absent means the folder shows no chats. */
  readonly folderChats?: Readonly<Record<number, readonly string[]>>
  /** A channel chat id mapped to its linked discussion supergroup chat id. */
  readonly discussions?: Readonly<Record<string, string>>
  /** Scheduled messages seeded into each chat's schedule queue, by chat id. */
  readonly scheduled?: Readonly<Record<string, readonly TelegramScheduled[]>>
  /** Polls seeded by chat id and then message id. */
  readonly polls?: Readonly<Record<string, Readonly<Record<number, TelegramPoll>>>>
  /** File bytes seeded by chat id, then message id, then file index. */
  readonly fileBytes?: Readonly<Record<string, Readonly<Record<number, readonly Uint8Array[]>>>>
  /** The user ids in each group chat, by chat id. */
  readonly memberIds?: Readonly<Record<string, readonly string[]>>
  /** User ids whose privacy settings refuse an add. */
  readonly privateUsers?: readonly string[]
  /** Pinned message ids seeded in each chat, by chat id. */
  readonly pinned?: Readonly<Record<string, readonly number[]>>
}

const SERVICE_CHAT = chat("777000", "user", "Service Notices", 1, 1, 1795168800, { username: "service_notices" })

const SAVED_PERSONAL = "1000001"
const KAI_CHAT = "2000101"
const BOT_CHAT = "3000202"
const ALPHA_GROUP = "-4000303"
const SAM_ONE_CHAT = "2000102"
const SAM_TWO_CHAT = "2000103"
const LEE_CHAT = "2000104"
const DESIGN_SUPERGROUP = "-1000000500000001"
const FORUM_SUPERGROUP = "-1000000500000002"
const DISCUSSION_GROUP = "-1000000500000003"
const CHANNEL = "-1000000600000001"
const READ_ONLY_CHANNEL = "-1000000600000002"

/** The `personal` account: two people with the same name, Project Alpha, a forum, a channel and the service chat. */
export const PERSONAL: FakeAccountData = {
  user: PERSONAL_USER,
  chats: [
    chat(SAVED_PERSONAL, "self", "Saved Messages", 0, 0, 1794985200),
    chat(KAI_CHAT, "user", "Kai Example", 2, 0, 1795161600, { username: "kaiexample" }),
    chat(BOT_CHAT, "bot", "Reminder Bot", 0, 0, 1794996000, { username: "reminder_example_bot" }),
    chat(ALPHA_GROUP, "group", "Project Alpha", 1, 0, 1795086000, { members: 3 }),
    chat(SAM_ONE_CHAT, "user", "Sam Example", 0, 0, 1795006800, { username: "sam_one" }),
    chat(SAM_TWO_CHAT, "user", "Sam Example", 0, 0, 1795010400, { username: "sam_two" }),
    chat(LEE_CHAT, "user", "Lee Example", 0, 0, 1795014000, { username: "lee_example" }),
    chat(DESIGN_SUPERGROUP, "supergroup", "Project Alpha Design", 1, 1, 1795166100, { username: "alpha_design", members: 12 }),
    chat(FORUM_SUPERGROUP, "supergroup", "Design Forum", 0, 0, 1795078800, { username: "design_forum", members: 20, forum: true }),
    chat(DISCUSSION_GROUP, "supergroup", "Release Notes Discussion", 1, 0, 1795093200, { username: "release_notes_chat", members: 15 }),
    chat(CHANNEL, "channel", "Release Notes", 0, 0, 1795089600, { username: "release_notes", members: 120 }),
    chat(READ_ONLY_CHANNEL, "channel", "Announcements", 0, 0, undefined, { username: "announcements", members: 50, canSend: false }),
    SERVICE_CHAT,
  ],
  messages: {
    [SAVED_PERSONAL]: [message(SAVED_PERSONAL, 1, 1794985200, ANA, "Remember the release code checklist.", { out: true })],
    [KAI_CHAT]: [
      message(KAI_CHAT, 2, 1794992400, KAI, "The release code is ready for review.", {
        files: [{ kind: "document", name: "release-notes.pdf", mime: "application/pdf", size: 24576 }],
      }),
      message(KAI_CHAT, 8, 1795078800, ANA, "Thanks. I will check the photo.", { out: true, files: [{ kind: "photo" }] }),
      message(KAI_CHAT, 10, 1795161600, KAI, "Voice note attached.", { files: [{ kind: "voice", mime: "audio/ogg", size: 4096 }] }),
    ],
    [BOT_CHAT]: [message(BOT_CHAT, 3, 1794996000, REMINDER_BOT, "Reminder: check the build code.")],
    [ALPHA_GROUP]: [
      message(ALPHA_GROUP, 4, 1794999600, LEE, "Kicking off Project Alpha."),
      message(ALPHA_GROUP, 9, 1795086000, KAI, "The prototype code is in the shared folder."),
    ],
    [SAM_ONE_CHAT]: [message(SAM_ONE_CHAT, 5, 1795006800, SAM_ONE, "Lunch tomorrow?")],
    [SAM_TWO_CHAT]: [message(SAM_TWO_CHAT, 6, 1795010400, SAM_TWO, "Can you share the code later?")],
    [LEE_CHAT]: [message(LEE_CHAT, 7, 1795014000, LEE, "See you at the design review.")],
    [DESIGN_SUPERGROUP]: [
      message(DESIGN_SUPERGROUP, 1, 1795082400, KAI, "Design review starts here. The code draft is linked.", { replies: 2 }),
      message(DESIGN_SUPERGROUP, 2, 1795083000, LEE, "I added the layout notes.", { replyToId: 1, threadId: 1 }),
      message(DESIGN_SUPERGROUP, 3, 1795083600, ANA, "Looks good to me.", { out: true, replyToId: 1, threadId: 1 }),
      message(DESIGN_SUPERGROUP, 4, 1795165200, KAI, "Ana, can you confirm the design code?", { mentioned: true }),
      message(DESIGN_SUPERGROUP, 5, 1795166100, MORGAN, "The rollout checklist is ready."),
    ],
    [FORUM_SUPERGROUP]: [
      message(FORUM_SUPERGROUP, 10, 1795075200, KAI, "Topic created: Colour palette."),
      message(FORUM_SUPERGROUP, 11, 1795078800, LEE, "I suggest teal and sand.", { threadId: 10 }),
    ],
    [DISCUSSION_GROUP]: [
      message(DISCUSSION_GROUP, 1, 1795091400, KAI, "Great news.", { replyToId: 1, threadId: 1 }),
      message(DISCUSSION_GROUP, 2, 1795093200, LEE, "When is the rollout?", { replyToId: 1, threadId: 1 }),
    ],
    [CHANNEL]: [message(CHANNEL, 1, 1795089600, ANA, "Version two is out. Full notes follow.", { out: true, replies: 2 })],
    "777000": [message("777000", 11, 1795168800, SERVICE, SERVICE_TEXT, { mentioned: true })],
  },
  folders: [
    { id: 1, title: "Projects" },
    { id: 2, title: "Friends" },
  ],
  folderChats: {
    1: [DESIGN_SUPERGROUP, ALPHA_GROUP, FORUM_SUPERGROUP, CHANNEL],
    2: [KAI_CHAT, SAM_ONE_CHAT, DESIGN_SUPERGROUP, SERVICE_CHAT.id],
  },
  discussions: { [CHANNEL]: DISCUSSION_GROUP },
}

const SAVED_WORK = "1000002"
const PRIYA_CHAT = "2100101"
const WORK_SUPERGROUP = "-1000000700000001"

/** The `work` account: its own private chat, supergroup, saved messages, folders and the service chat. */
export const WORK: FakeAccountData = {
  user: WORK_USER,
  chats: [
    chat(SAVED_WORK, "self", "Saved Messages", 0, 0, 1795089600),
    chat(PRIYA_CHAT, "user", "Priya Example", 1, 0, 1795165200, { username: "priyaexample" }),
    chat(WORK_SUPERGROUP, "supergroup", "Bo Team", 2, 1, 1795167000, { username: "bo_team", members: 8 }),
    SERVICE_CHAT,
  ],
  messages: {
    [SAVED_WORK]: [message(SAVED_WORK, 1, 1795089600, BO, "Work notes for the client review.", { out: true })],
    [PRIYA_CHAT]: [message(PRIYA_CHAT, 2, 1795165200, PRIYA, "The client code review is at noon.")],
    [WORK_SUPERGROUP]: [
      message(WORK_SUPERGROUP, 1, 1795086000, PRIYA, "The deploy code is ready."),
      message(WORK_SUPERGROUP, 2, 1795167000, PRIYA, "Bo, the client code is ready.", { mentioned: true }),
    ],
    "777000": [message("777000", 3, 1795168800, SERVICE, SERVICE_TEXT, { mentioned: true })],
  },
  folders: [
    { id: 1, title: "Clients" },
    { id: 2, title: "Ops" },
  ],
  folderChats: {
    1: [PRIYA_CHAT, WORK_SUPERGROUP],
    2: [WORK_SUPERGROUP, SERVICE_CHAT.id],
  },
}

const ACCOUNTS: Readonly<Record<string, FakeAccountData>> = { personal: PERSONAL, work: WORK }

/** The fixed time a sent message gets when the fake has no clock, in Unix seconds. */
export const DEFAULT_SENT_DATE = 1795172400

/** The standard emoji the fake accepts as a reaction; an emoji outside this list is refused. */
export const FAKE_REACTIONS: readonly string[] = ["👍", "❤️", "🔥", "😂", "🎉"]

/** What a test can change in the fake: aliases without a session, and another failure for one alias. */
export interface FakeTelegramOptions {
  /** Aliases with no session: their reads refuse with NEEDS_SIGN_IN, as the real port does. */
  readonly signedOut?: readonly string[]
  /** Another failure for one alias, thrown from its reads. */
  readonly failures?: Readonly<Record<string, Error | string>>
  /** A failure for one alias, thrown from its send before anything is appended. */
  readonly sendFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its sendFiles before anything is appended. */
  readonly sendFilesFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its edit before anything changes. */
  readonly editFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its remove before anything changes. */
  readonly removeFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its markRead before anything changes. */
  readonly markReadFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its saveDraft before anything changes. */
  readonly draftFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its react before anything changes. */
  readonly reactFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its schedule before anything is queued. */
  readonly scheduleFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its cancelScheduled before anything is removed. */
  readonly cancelFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its createPoll before anything is added. */
  readonly pollFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its invite before anything changes. */
  readonly inviteFailures?: Readonly<Record<string, Error>>
  /** A failure for one alias, thrown from its download before any bytes are answered. */
  readonly downloadFailures?: Readonly<Record<string, Error>>
  /** Chat ids whose administrators allow no reactions; setting one there is refused. */
  readonly noReactions?: readonly string[]
  /** Chat ids that refuse a poll; creating one there is refused. */
  readonly noPolls?: readonly string[]
  /** Account data for one alias, replacing the built-in data for that alias. */
  readonly data?: Readonly<Record<string, FakeAccountData>>
  /** The clock for a sent message's date, in milliseconds or Unix seconds; the fixed default when absent. */
  readonly now?: () => number
  /** Per-alias failures thrown by `forward`. */
  readonly forwardFailures?: Readonly<Record<string, unknown>>
  /** Per-alias failures thrown by `pin`. */
  readonly pinFailures?: Readonly<Record<string, unknown>>
  /** Per-alias failures thrown by `unpin`. */
  readonly unpinFailures?: Readonly<Record<string, unknown>>
  /** Per-alias failures thrown by `archive`. */
  readonly archiveFailures?: Readonly<Record<string, unknown>>
  /** Per-alias failures thrown by `closePoll`. */
  readonly closePollFailures?: Readonly<Record<string, unknown>>
  /** Chat ids that refuse forwarding. */
  readonly noForward?: readonly string[]
  /** Chat ids that refuse pinning/unpinning. */
  readonly noPin?: readonly string[]
}

/** One message a test makes arrive: the fields a test sets, with the rest filled in. */
export interface FakeArrival {
  readonly chatId: string
  readonly id?: number
  readonly date?: number
  readonly out?: boolean
  readonly from?: TelegramSender
  readonly text?: string
  readonly replyToId?: number
  readonly threadId?: number
  readonly replies?: number
  readonly mentioned?: boolean
  readonly files?: readonly TelegramFile[]
}

/** One read the fake received. */
export interface TelegramCall {
  /** The port method's name. */
  readonly method: string
  /** The alias the call named. */
  readonly alias: string
  /** The input, for a method that takes one. */
  readonly input?: unknown
  /** The abort signal the call carried. */
  readonly signal: AbortSignal | undefined
  /** The complete positional argument list the method received, in order. */
  readonly args: readonly unknown[]
  /** Any positional arguments beyond the method's declared parameters. */
  readonly extraArguments?: readonly unknown[]
}

/** The fake port, with the reads it received. */
export interface FakeTelegram extends TelegramPort {
  readonly calls: readonly TelegramCall[]
  user(alias: string, signal?: AbortSignal): Promise<TelegramUser>
  /** Change one folder's member chat ids after creation, for tests of membership at read time. */
  setFolderChats(alias: string, folderId: number, chatIds: readonly string[]): void
  /** Append one message to the account's data and tell each listener of that alias one note. */
  arrive(alias: string, message: FakeArrival): void
}

function pageToken(offset: number): string {
  return `v1:${offset}`
}

function offsetOf(token: string | undefined): number {
  if (token === undefined) return 0
  const match = /^v1:(\d+)$/.exec(token)
  if (match === null) throw badOffset()
  return Number(match[1])
}

function byNewest(left: TelegramMessage, right: TelegramMessage): number {
  return right.date - left.date || right.id - left.id || left.chatId.localeCompare(right.chatId)
}

function paginate<T>(items: readonly T[], token: string | undefined, limit: number): { readonly items: readonly T[]; readonly next?: string } {
  const start = offsetOf(token)
  const slice = items.slice(start, start + Math.max(0, limit))
  const end = start + slice.length
  return { items: slice, ...(end < items.length ? { next: pageToken(end) } : {}) }
}

function allMessages(data: FakeAccountData): TelegramMessage[] {
  return Object.values(data.messages).flatMap((messages) => [...messages])
}

function inWindow(message: TelegramMessage, since: number | undefined, until: number | undefined): boolean {
  return (since === undefined || message.date >= since) && (until === undefined || message.date <= until)
}

interface CopyData {
  readonly user: TelegramUser
  chats: TelegramChat[]
  readonly folders: readonly TelegramFolder[]
  folderChats: Record<number, readonly string[]>
  readonly discussions?: Readonly<Record<string, string>>
  messages: Record<string, readonly TelegramMessage[]>
  drafts: Record<string, string>
  reactions: Record<string, string>
  scheduled: Record<string, TelegramScheduled[]>
  scheduledSeqs: Record<string, number>
  polls: Record<string, Record<number, TelegramPoll>>
  fileBytes: Record<string, Record<number, readonly Uint8Array[]>>
  memberIds: Record<string, readonly string[]>
  privateUsers: readonly string[]
  pinned: Record<string, number[]>
}

const FAKE_STATE = new WeakMap<
  FakeTelegram,
  {
    readonly draft: (alias: string, chat: string) => string | undefined
    readonly reaction: (alias: string, chat: string, id: number) => string | undefined
    readonly queue: (alias: string, chat: string) => readonly TelegramScheduled[]
    readonly members: (alias: string, chat: string) => readonly string[]
    readonly pinned: (alias: string, chat: string) => readonly number[]
    readonly attachments: (alias: string, chat: string, messageId: number) => readonly Uint8Array[]
  }
>()

const SHARED_SEQUENCE: ReadonlySet<ChatKind> = new Set(["self", "user", "bot", "group"])

/** A deterministic Telegram port for tests: `personal` and `work` hold two synthetic accounts, with no network. */
export function fakeTelegram(options: FakeTelegramOptions = {}): FakeTelegram {
  const calls: TelegramCall[] = []
  const copies = new Map<string, CopyData>()
  const watchers = new Map<string, Set<(note: TelegramNote) => void>>()
  const immutableClone = (value: unknown, seen = new WeakMap<object, unknown>()): unknown => {
    if (value instanceof Uint8Array) return new Uint8Array(value)
    if (typeof value !== "object" || value === null) return value
    const existing = seen.get(value)
    if (existing !== undefined) return existing
    if (Array.isArray(value)) {
      const copied: unknown[] = []
      seen.set(value, copied)
      for (const item of value) copied.push(immutableClone(item, seen))
      return Object.freeze(copied)
    }
    const copied: Record<string, unknown> = {}
    seen.set(value, copied)
    for (const [key, item] of Object.entries(value)) copied[key] = immutableClone(item, seen)
    return Object.freeze(copied)
  }
  const snapshotArgument = (value: unknown): unknown => {
    if (value instanceof AbortSignal || typeof value === "function") return value
    return immutableClone(value)
  }
  const record = (
    method: string,
    alias: string,
    signal: AbortSignal | undefined,
    input?: unknown,
    rawArguments?: IArguments | readonly unknown[],
  ): void => {
    const raw = rawArguments === undefined ? [alias, signal] : Array.from(rawArguments)
    const declared = method === "user" || method === "folders" || method === "unwatch" ? 2 : 3
    const extra = raw.length > declared ? raw.slice(declared) : []
    const args = Object.freeze(raw.map(snapshotArgument))
    const extraArguments = extra.length === 0 ? undefined : Object.freeze(extra.map(snapshotArgument))
    if (input === undefined) {
      calls.push(Object.freeze({ method, alias, signal, args, ...(extraArguments === undefined ? {} : { extraArguments }) }))
      return
    }
    const stored = immutableClone(input)
    const entry = {
      method,
      alias,
      get input(): unknown {
        return immutableClone(stored)
      },
      signal,
      args,
      ...(extraArguments === undefined ? {} : { extraArguments }),
    }
    calls.push(Object.freeze(entry))
  }
  const baseOf = (alias: string): FakeAccountData => {
    const found = options.data?.[alias] ?? ACCOUNTS[alias]
    if (found === undefined) throw needsSignIn(alias)
    return found
  }
  const copyOf = (alias: string, source: FakeAccountData): CopyData => {
    const existing = copies.get(alias)
    if (existing !== undefined) return existing
    const scheduled: Record<string, TelegramScheduled[]> = {}
    const scheduledSeqs: Record<string, number> = {}
    for (const [chatId, entries] of Object.entries(source.scheduled ?? {})) {
      scheduled[chatId] = [...entries]
      scheduledSeqs[chatId] = entries.reduce((highest, entry) => Math.max(highest, entry.id), 0)
    }
    const polls: Record<string, Record<number, TelegramPoll>> = {}
    for (const [chatId, byMessage] of Object.entries(source.polls ?? {})) {
      const copied: Record<number, TelegramPoll> = {}
      for (const [messageId, poll] of Object.entries(byMessage)) {
        copied[Number(messageId)] = { ...poll, options: poll.options.map((option) => ({ ...option })) }
      }
      polls[chatId] = copied
    }
    const memberIds: Record<string, readonly string[]> = {}
    for (const [chatId, ids] of Object.entries(source.memberIds ?? {})) memberIds[chatId] = [...ids]
    const fileBytes: Record<string, Record<number, readonly Uint8Array[]>> = {}
    for (const [chatId, byMessage] of Object.entries(source.fileBytes ?? {})) {
      const copied: Record<number, readonly Uint8Array[]> = {}
      for (const [messageId, files] of Object.entries(byMessage)) {
        copied[Number(messageId)] = files.map((bytes) => new Uint8Array(bytes))
      }
      fileBytes[chatId] = copied
    }
    const copy: CopyData = {
      user: source.user,
      chats: [...source.chats],
      folders: source.folders,
      folderChats: { ...(source.folderChats ?? {}) },
      ...(source.discussions === undefined ? {} : { discussions: source.discussions }),
      messages: Object.fromEntries(Object.entries(source.messages).map(([chatId, messages]) => [chatId, [...messages]])),
      drafts: {},
      reactions: {},
      scheduled,
      scheduledSeqs,
      polls,
      fileBytes,
      memberIds,
      privateUsers: source.privateUsers === undefined ? [] : [...source.privateUsers],
      pinned: Object.fromEntries(
        Object.entries(source.pinned ?? {}).map(([chatId, ids]) => [chatId, [...ids]]),
      ),
    }
    copies.set(alias, copy)
    return copy
  }
  const accountOf = (alias: string): CopyData => {
    if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
    const failure = options.failures?.[alias]
    if (failure !== undefined) throw typeof failure === "string" ? new Error(failure) : failure
    const source = baseOf(alias)
    const existing = copies.get(alias)
    return existing ?? copyOf(alias, source)
  }
  const withNewest = (data: FakeAccountData | CopyData, chat: TelegramChat): TelegramChat => {
    let newest: TelegramMessage | undefined
    for (const entry of data.messages[chat.id] ?? []) {
      if (newest === undefined || entry.id > newest.id) newest = entry
    }
    return newest === undefined ? chat : { ...chat, lastMessageAt: newest.date }
  }
  const chatsOf = (data: FakeAccountData | CopyData): TelegramChat[] =>
    data.chats
      .map((chat) => withNewest(data, chat))
      .sort((left, right) => (right.lastMessageAt ?? -1) - (left.lastMessageAt ?? -1) || left.id.localeCompare(right.id))
  const chatMessages = (data: FakeAccountData | CopyData, chatId: string): readonly TelegramMessage[] => {
    if (!data.chats.some((entry) => entry.id === chatId)) throw noChat(chatId)
    return data.messages[chatId] ?? []
  }
  const notify = (alias: string, message: TelegramMessage): void => {
    const listeners = watchers.get(alias)
    if (listeners === undefined) return
    const note: TelegramNote = {
      chatId: message.chatId,
      ...(message.from === undefined ? {} : { fromId: message.from.id }),
      mentioned: message.mentioned,
    }
    for (const listener of [...listeners]) {
      try {
        listener(note)
      } catch {
        // A listener must never break the port.
      }
    }
  }
  const nextMessageId = (data: CopyData, chat: TelegramChat, chatId: string): number => {
    const existing = data.messages[chatId] ?? []
    if (chat.kind === "supergroup" || chat.kind === "channel") {
      return existing.reduce((highest, entry) => Math.max(highest, entry.id), 0) + 1
    }
    let highest = 0
    for (const [otherChatId, messages] of Object.entries(data.messages)) {
      const shared = data.chats.find((entry) => entry.id === otherChatId)
      if (shared === undefined || !SHARED_SEQUENCE.has(shared.kind)) continue
      for (const entry of messages) highest = Math.max(highest, entry.id)
    }
    return highest + 1
  }
  const senderOf = (data: CopyData): TelegramSender => ({
    id: data.user.id,
    name: data.user.name,
    ...(data.user.username === undefined ? {} : { username: data.user.username }),
  })
  const clockDate = (): number => {
    const rawNow = options.now?.()
    return rawNow === undefined ? DEFAULT_SENT_DATE : rawNow >= 100_000_000_000 ? Math.floor(rawNow / 1000) : rawNow
  }
  const append = (data: CopyData, message: FakeArrival): TelegramMessage => {
    const chatIndex = data.chats.findIndex((entry) => entry.id === message.chatId)
    if (chatIndex === -1) throw noChat(message.chatId)
    const chat = data.chats[chatIndex] as TelegramChat
    const existing = data.messages[message.chatId] ?? []
    let id: number
    if (message.id !== undefined) {
      id = message.id
    } else if (chat.kind === "supergroup" || chat.kind === "channel") {
      id = existing.reduce((highest, entry) => Math.max(highest, entry.id), 0) + 1
    } else {
      let highest = 0
      for (const [chatId, messages] of Object.entries(data.messages)) {
        const shared = data.chats.find((entry) => entry.id === chatId)
        if (shared === undefined || !SHARED_SEQUENCE.has(shared.kind)) continue
        for (const entry of messages) highest = Math.max(highest, entry.id)
      }
      id = highest + 1
    }
    const rawNow = options.now?.()
    const clockDate =
      rawNow === undefined ? DEFAULT_SENT_DATE : rawNow >= 100_000_000_000 ? Math.floor(rawNow / 1000) : rawNow
    const date = message.date ?? clockDate
    const from =
      message.from ??
      (message.out === true
        ? {
            id: data.user.id,
            name: data.user.name,
            ...(data.user.username === undefined ? {} : { username: data.user.username }),
          }
        : undefined)
    const arrived: TelegramMessage = {
      chatId: message.chatId,
      id,
      date,
      out: message.out ?? false,
      ...(from === undefined ? {} : { from }),
      text: message.text ?? "",
      ...(message.replyToId === undefined ? {} : { replyToId: message.replyToId }),
      ...(message.threadId === undefined ? {} : { threadId: message.threadId }),
      ...(message.replies === undefined ? {} : { replies: message.replies }),
      mentioned: message.mentioned ?? false,
      files: message.files ?? [],
    }
    data.messages[message.chatId] = [...existing, arrived]
    data.chats[chatIndex] = { ...chat, lastMessageAt: date }
    return arrived
  }

  const port: FakeTelegram = {
    calls,
    setFolderChats(alias, folderId, chatIds) {
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      if (!data.folders.some((folder) => folder.id === folderId)) {
        throw new Error(`no folder has the id ${folderId} for ${alias}`)
      }
      data.folderChats[folderId] = [...chatIds]
    },
    arrive(alias, message) {
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const arrived = append(data, message)
      notify(alias, arrived)
    },
    async user(alias, signal) {
      record("user", alias, signal, undefined, arguments)
      return accountOf(alias).user
    },
    async chats(alias, input, signal) {
      record("chats", alias, signal, input, arguments)
      const data = accountOf(alias)
      const page = paginate(chatsOf(data), input.offset, input.limit)
      return { chats: page.items, ...(page.next === undefined ? {} : { next: page.next }) }
    },
    async chat(alias, ref, signal) {
      record("chat", alias, signal, ref, arguments)
      const data = accountOf(alias)
      const found =
        "id" in ref
          ? data.chats.find((entry) => entry.id === ref.id)
          : data.chats.find((entry) => entry.username?.toLowerCase() === ref.username.toLowerCase())
      return found === undefined ? undefined : withNewest(data, found)
    },
    async history(alias, input, signal) {
      record("history", alias, signal, input, arguments)
      const data = accountOf(alias)
      const kept = chatMessages(data, input.chat)
        .filter((entry) => (input.beforeId === undefined || entry.id < input.beforeId) && (input.afterId === undefined || entry.id > input.afterId))
        .filter((entry) => inWindow(entry, input.since, input.until))
        .filter((entry) => input.fromId === undefined || entry.from?.id === input.fromId)
        .sort(byNewest)
      return kept.slice(0, Math.max(0, input.limit))
    },
    async newer(alias, input, signal) {
      record("newer", alias, signal, input, arguments)
      const data = accountOf(alias)
      const ordered = [...chatMessages(data, input.chat)].sort((left, right) => left.id - right.id)
      let kept: readonly TelegramMessage[]
      if (input.afterId !== undefined) {
        const afterId = input.afterId
        kept = ordered.filter((entry) => entry.id > afterId)
      } else if (input.since !== undefined) {
        const since = input.since
        const start = ordered.findIndex((entry) => entry.date >= since)
        kept = start === -1 ? [] : ordered.slice(start)
      } else {
        kept = ordered
      }
      return kept.slice(0, Math.max(0, input.limit))
    },
    async message(alias, input, signal) {
      record("message", alias, signal, input, arguments)
      const data = accountOf(alias)
      return chatMessages(data, input.chat).find((entry) => entry.id === input.id)
    },
    async download(alias, input, signal) {
      record("download", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const downloadFailure = options.downloadFailures?.[alias]
      if (downloadFailure !== undefined) throw downloadFailure
      const data = accountOf(alias)
      if (!data.chats.some((entry) => entry.id === input.chat)) throw noChat(input.chat)
      const found = (data.messages[input.chat] ?? []).find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(input.chat, input.id)
      if (found.files[input.index] === undefined) throw noFile(input.chat, input.id, input.index)
      const bytes = data.fileBytes[input.chat]?.[input.id]?.[input.index]
      if (bytes === undefined) throw noFile(input.chat, input.id, input.index)
      if (bytes.length > input.maxBytes) throw fileTooLarge(input.maxBytes)
      return new Uint8Array(bytes)
    },
    async search(alias, input, signal) {
      record("search", alias, signal, input, arguments)
      const data = accountOf(alias)
      if (input.fromId !== undefined && input.chat === undefined) throw new Error("search across every chat cannot filter by sender")
      const pool =
        input.chat === undefined
          ? allMessages(data)
          : chatMessages(data, input.chat)
      const query = input.query.toLowerCase()
      const kept = pool
        .filter((entry) => entry.text.toLowerCase().includes(query))
        .filter((entry) => input.fromId === undefined || entry.from?.id === input.fromId)
        .filter((entry) => inWindow(entry, input.since, input.until))
        .sort(byNewest)
      const page = paginate(kept, input.offset, input.limit)
      return { messages: page.items, ...(page.next === undefined ? {} : { next: page.next }) }
    },
    async thread(alias, input, signal) {
      record("thread", alias, signal, input, arguments)
      const data = accountOf(alias)
      chatMessages(data, input.chat)
      const discussion = data.discussions?.[input.chat]
      const pools = [input.chat, ...(discussion === undefined ? [] : [discussion])].map((chatId) => data.messages[chatId] ?? [])
      const kept = pools
        .flatMap((messages) => [...messages])
        .filter((entry) => entry.threadId === input.rootId)
        .filter((entry) => input.beforeId === undefined || entry.id < input.beforeId)
        .sort(byNewest)
      return kept.slice(0, Math.max(0, input.limit))
    },
    async mentions(alias, input, signal) {
      record("mentions", alias, signal, input, arguments)
      const data = accountOf(alias)
      const kept = allMessages(data)
        .filter((entry) => entry.mentioned && entry.date >= input.since)
        .sort(byNewest)
      const page = paginate(kept, input.offset, input.limit)
      return { messages: page.items, ...(page.next === undefined ? {} : { next: page.next }) }
    },
    async folders(alias, signal) {
      record("folders", alias, signal, undefined, arguments)
      return accountOf(alias).folders
    },
    async folderChats(alias, input, signal) {
      record("folderChats", alias, signal, input, arguments)
      const data = accountOf(alias)
      if (!data.folders.some((folder) => folder.id === input.folder)) return undefined
      const members = new Set(data.folderChats[input.folder] ?? [])
      return chatsOf(data).filter((chat) => members.has(chat.id))
    },
    async watch(alias, listener, signal) {
      record("watch", alias, signal, undefined, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      baseOf(alias)
      const listeners = watchers.get(alias) ?? new Set()
      listeners.add(listener)
      watchers.set(alias, listeners)
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        record("unwatch", alias, signal)
        listeners.delete(listener)
        if (listeners.size === 0) watchers.delete(alias)
      }
    },
    async send(alias, input, signal) {
      record("send", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const sendFailure = options.sendFailures?.[alias]
      if (sendFailure !== undefined) throw sendFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canSend === false) throw cannotWrite(chat.id)
      const existing = data.messages[input.chat] ?? []
      let threadId = input.topicId
      if (input.replyToId !== undefined) {
        const replied = existing.find((entry) => entry.id === input.replyToId)
        if (replied === undefined) throw noMessage(chat.id, input.replyToId)
        if (replied.threadId !== undefined) threadId = replied.threadId
        else if (chat.kind === "supergroup" && chat.forum !== true && replied.replyToId === undefined) threadId = replied.id
      }
      let id: number
      if (chat.kind === "supergroup" || chat.kind === "channel") {
        id = existing.reduce((highest, entry) => Math.max(highest, entry.id), 0) + 1
      } else {
        let highest = 0
        for (const [chatId, messages] of Object.entries(data.messages)) {
          const shared = data.chats.find((entry) => entry.id === chatId)
          if (shared === undefined || !SHARED_SEQUENCE.has(shared.kind)) continue
          for (const entry of messages) highest = Math.max(highest, entry.id)
        }
        id = highest + 1
      }
      const rawNow = options.now?.()
      const date =
        rawNow === undefined ? DEFAULT_SENT_DATE : rawNow >= 100_000_000_000 ? Math.floor(rawNow / 1000) : rawNow
      const from: TelegramSender = {
        id: data.user.id,
        name: data.user.name,
        ...(data.user.username === undefined ? {} : { username: data.user.username }),
      }
      const sent: TelegramMessage = {
        chatId: input.chat,
        id,
        date,
        out: true,
        from,
        text: input.text,
        ...(input.replyToId === undefined ? {} : { replyToId: input.replyToId }),
        ...(threadId === undefined ? {} : { threadId }),
        mentioned: false,
        files: [],
      }
      data.messages[input.chat] = [...existing, sent]
      data.chats[chatIndex] = { ...chat, lastMessageAt: date }
      notify(alias, sent)
      return { id, date }
    },
    async sendFiles(alias, input, signal) {
      record("sendFiles", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const sendFilesFailure = options.sendFilesFailures?.[alias]
      if (sendFilesFailure !== undefined) throw sendFilesFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canSend === false) throw cannotWrite(chat.id)
      if (chat.canSendFiles === false) throw cannotSendFiles(chat.id)
      if (input.files.length === 0 || input.files.length > 10 || input.files.some((file) => file.bytes.length === 0)) {
        throw badFiles(chat.id)
      }
      const existing = data.messages[input.chat] ?? []
      let firstId: number
      if (chat.kind === "supergroup" || chat.kind === "channel") {
        firstId = existing.reduce((highest, entry) => Math.max(highest, entry.id), 0) + 1
      } else {
        let highest = 0
        for (const [chatId, messages] of Object.entries(data.messages)) {
          const shared = data.chats.find((entry) => entry.id === chatId)
          if (shared === undefined || !SHARED_SEQUENCE.has(shared.kind)) continue
          for (const entry of messages) highest = Math.max(highest, entry.id)
        }
        firstId = highest + 1
      }
      const date = clockDate()
      const from = senderOf(data)
      const messages = [...existing]
      const ids: number[] = []
      const sentMessages: TelegramMessage[] = []
      input.files.forEach((file, index) => {
        const id = firstId + index
        ids.push(id)
        const bytes = new Uint8Array(file.bytes)
        data.fileBytes[input.chat] = {
          ...(data.fileBytes[input.chat] ?? {}),
          [id]: [bytes],
        }
        const sent: TelegramMessage = {
          chatId: input.chat,
          id,
          date,
          out: true,
          from,
          text: index === 0 ? input.caption : "",
          mentioned: false,
          files: [{ kind: "document", name: file.name, size: file.bytes.length }],
        }
        messages.push(sent)
        sentMessages.push(sent)
      })
      data.messages[input.chat] = messages
      data.chats[chatIndex] = { ...chat, lastMessageAt: date }
      for (const sent of sentMessages) notify(alias, sent)
      return { ids, date }
    },
    async edit(alias, input, signal) {
      record("edit", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const editFailure = options.editFailures?.[alias]
      if (editFailure !== undefined) throw editFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canSend === false) throw cannotWrite(chat.id)
      const existing = data.messages[input.chat] ?? []
      const found = existing.find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(chat.id, input.id)
      if (found.out !== true) throw cannotChange(chat.id, input.id)
      const rawNow = options.now?.()
      const date =
        rawNow === undefined ? DEFAULT_SENT_DATE : rawNow >= 100_000_000_000 ? Math.floor(rawNow / 1000) : rawNow
      const updated: TelegramMessage = { ...found, text: input.text, editedAt: date }
      data.messages[input.chat] = existing.map((entry) => (entry.id === input.id ? updated : entry))
      return { date }
    },
    async remove(alias, input, signal) {
      record("remove", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const removeFailure = options.removeFailures?.[alias]
      if (removeFailure !== undefined) throw removeFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      const existing = data.messages[input.chat] ?? []
      const found = existing.find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(chat.id, input.id)
      if (found.out !== true) throw cannotChange(chat.id, input.id)
      data.messages[input.chat] = existing.filter((entry) => entry.id !== input.id)
    },
    async markRead(alias, input, signal) {
      record("markRead", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const markReadFailure = options.markReadFailures?.[alias]
      if (markReadFailure !== undefined) throw markReadFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      const existing = data.messages[input.chat] ?? []
      const unread = existing.filter((entry) => entry.id > input.maxId && entry.out !== true).length
      data.chats[chatIndex] = { ...chat, unread }
    },
    async saveDraft(alias, input, signal) {
      record("saveDraft", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const draftFailure = options.draftFailures?.[alias]
      if (draftFailure !== undefined) throw draftFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canSend === false) throw cannotWrite(chat.id)
      data.drafts[input.chat] = input.text
    },
    async react(alias, input, signal) {
      record("react", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const reactFailure = options.reactFailures?.[alias]
      if (reactFailure !== undefined) throw reactFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      const existing = data.messages[input.chat] ?? []
      const found = existing.find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(chat.id, input.id)
      const key = `${input.chat}:${input.id}`
      if (input.emoji === undefined) {
        delete data.reactions[key]
        return
      }
      if (!FAKE_REACTIONS.includes(input.emoji) || options.noReactions?.includes(chat.id) === true) {
        throw badReaction(input.emoji, chat.id)
      }
      data.reactions[key] = input.emoji
    },
    async schedule(alias, input, signal) {
      record("schedule", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const scheduleFailure = options.scheduleFailures?.[alias]
      if (scheduleFailure !== undefined) throw scheduleFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canSend === false) throw cannotWrite(chat.id)
      const queue = data.scheduled[input.chat] ?? []
      const id = (data.scheduledSeqs[input.chat] ?? 0) + 1
      data.scheduledSeqs[input.chat] = id
      const from: TelegramSender = {
        id: data.user.id,
        name: data.user.name,
        ...(data.user.username === undefined ? {} : { username: data.user.username }),
      }
      const entry: TelegramScheduled = {
        chatId: input.chat,
        id,
        sendAt: input.sendAt,
        out: true,
        from,
        text: input.text,
        files: [],
      }
      data.scheduled[input.chat] = [...queue, entry]
      return { id, sendAt: input.sendAt }
    },
    async scheduled(alias, input, signal) {
      record("scheduled", alias, signal, input, arguments)
      const data = accountOf(alias)
      if (!data.chats.some((entry) => entry.id === input.chat)) throw noChat(input.chat)
      return [...(data.scheduled[input.chat] ?? [])].sort((left, right) => left.sendAt - right.sendAt || left.id - right.id)
    },
    async cancelScheduled(alias, input, signal) {
      record("cancelScheduled", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const cancelFailure = options.cancelFailures?.[alias]
      if (cancelFailure !== undefined) throw cancelFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const queue = data.scheduled[input.chat] ?? []
      const found = queue.find((entry) => entry.id === input.id)
      if (found === undefined) throw noScheduled(input.chat, input.id)
      if (found.out !== true) throw cannotCancel(input.chat, input.id)
      data.scheduled[input.chat] = queue.filter((entry) => entry.id !== input.id)
    },
    async createPoll(alias, input, signal) {
      record("createPoll", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const pollFailure = options.pollFailures?.[alias]
      if (pollFailure !== undefined) throw pollFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canSend === false) throw cannotWrite(chat.id)
      if (options.noPolls?.includes(chat.id) === true) throw cannotPoll(chat.id)
      const question = input.question.trim()
      const optionTexts = input.options.map((option) => option.trim())
      if (
        question === "" ||
        input.options.length < 2 ||
        optionTexts.some((option) => option === "") ||
        new Set(optionTexts).size !== optionTexts.length
      ) {
        throw badPoll(chat.id)
      }
      const existing = data.messages[input.chat] ?? []
      const id = nextMessageId(data, chat, input.chat)
      const date = clockDate()
      const sent: TelegramMessage = {
        chatId: input.chat,
        id,
        date,
        out: true,
        from: senderOf(data),
        text: "",
        mentioned: false,
        files: [],
      }
      data.messages[input.chat] = [...existing, sent]
      data.chats[chatIndex] = { ...chat, lastMessageAt: date }
      const poll: TelegramPoll = {
        question,
        options: optionTexts.map((text) => ({ text, voters: 0 })),
        totalVoters: 0,
        closed: false,
        multiple: input.multiple,
        anonymous: input.anonymous,
        quiz: false,
      }
      data.polls[input.chat] = { ...(data.polls[input.chat] ?? {}), [id]: poll }
      notify(alias, sent)
      return { id, date }
    },
    async poll(alias, input, signal) {
      record("poll", alias, signal, input, arguments)
      const data = accountOf(alias)
      if (!data.chats.some((entry) => entry.id === input.chat)) throw noChat(input.chat)
      return data.polls[input.chat]?.[input.id]
    },
    async invite(alias, input, signal) {
      record("invite", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const inviteFailure = options.inviteFailures?.[alias]
      if (inviteFailure !== undefined) throw inviteFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (chat.canInvite === false) throw cannotInvite(chat.id)
      if (
        !data.chats.some(
          (entry) => entry.id === input.user && (entry.kind === "user" || entry.kind === "bot" || entry.kind === "self"),
        )
      ) {
        throw noUser(input.user)
      }
      const members = data.memberIds[input.chat] ?? []
      if (members.includes(input.user)) throw alreadyMember(input.user, input.chat)
      if (data.privateUsers.includes(input.user)) throw cannotBeInvited(input.user, input.chat)
      data.memberIds[input.chat] = [...members, input.user]
      if (chat.members !== undefined) data.chats[chatIndex] = { ...chat, members: chat.members + 1 }
    },
    async forward(alias, input, signal) {
      record("forward", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const forwardFailure = options.forwardFailures?.[alias]
      if (forwardFailure !== undefined) throw forwardFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const fromChat = data.chats.find((entry) => entry.id === input.fromChat)
      if (fromChat === undefined) throw noChat(input.fromChat)
      const toIndex = data.chats.findIndex((entry) => entry.id === input.toChat)
      if (toIndex === -1) throw noChat(input.toChat)
      const toChat = data.chats[toIndex] as TelegramChat
      if (options.noForward?.includes(fromChat.id) === true) throw cannotForward(fromChat.id)
      if (toChat.canSend === false) throw cannotWrite(toChat.id)
      const original = (data.messages[input.fromChat] ?? []).find((entry) => entry.id === input.id)
      if (original === undefined) throw noMessage(input.fromChat, input.id)
      const id = nextMessageId(data, toChat, input.toChat)
      const date = clockDate()
      const forwarded: TelegramMessage = {
        chatId: input.toChat,
        id,
        date,
        out: true,
        from: senderOf(data),
        text: original.text,
        mentioned: false,
        files: [...original.files],
      }
      const sourceBytes = data.fileBytes[input.fromChat]?.[input.id] ?? []
      if (sourceBytes.length > 0) {
        data.fileBytes[input.toChat] = {
          ...(data.fileBytes[input.toChat] ?? {}),
          [id]: sourceBytes.map((bytes) => new Uint8Array(bytes)),
        }
      }
      data.messages[input.toChat] = [...(data.messages[input.toChat] ?? []), forwarded]
      data.chats[toIndex] = { ...toChat, lastMessageAt: date }
      notify(alias, forwarded)
      return { id, date }
    },
    async pin(alias, input, signal) {
      record("pin", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const pinFailure = options.pinFailures?.[alias]
      if (pinFailure !== undefined) throw pinFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chat = data.chats.find((entry) => entry.id === input.chat)
      if (chat === undefined) throw noChat(input.chat)
      if (options.noPin?.includes(chat.id) === true) throw cannotPin(chat.id)
      const found = (data.messages[input.chat] ?? []).find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(chat.id, input.id)
      const current = data.pinned[input.chat] ?? []
      if (!current.includes(input.id)) data.pinned[input.chat] = [...current, input.id]
    },
    async unpin(alias, input, signal) {
      record("unpin", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const unpinFailure = options.unpinFailures?.[alias]
      if (unpinFailure !== undefined) throw unpinFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chat = data.chats.find((entry) => entry.id === input.chat)
      if (chat === undefined) throw noChat(input.chat)
      if (options.noPin?.includes(chat.id) === true) throw cannotPin(chat.id)
      const found = (data.messages[input.chat] ?? []).find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(chat.id, input.id)
      data.pinned[input.chat] = (data.pinned[input.chat] ?? []).filter((id) => id !== input.id)
    },
    async archive(alias, input, signal) {
      record("archive", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const archiveFailure = options.archiveFailures?.[alias]
      if (archiveFailure !== undefined) throw archiveFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chatIndex = data.chats.findIndex((entry) => entry.id === input.chat)
      if (chatIndex === -1) throw noChat(input.chat)
      const chat = data.chats[chatIndex] as TelegramChat
      if (input.archived) {
        data.chats[chatIndex] = { ...chat, archived: true }
      } else {
        const { archived: _archived, ...rest } = chat
        data.chats[chatIndex] = rest
      }
    },
    async closePoll(alias, input, signal) {
      record("closePoll", alias, signal, input, arguments)
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const closeFailure = options.closePollFailures?.[alias]
      if (closeFailure !== undefined) throw closeFailure
      const source = baseOf(alias)
      const data = copyOf(alias, source)
      const chat = data.chats.find((entry) => entry.id === input.chat)
      if (chat === undefined) throw noChat(input.chat)
      const found = (data.messages[input.chat] ?? []).find((entry) => entry.id === input.id)
      if (found === undefined) throw noMessage(chat.id, input.id)
      const existing = data.polls[input.chat]?.[input.id]
      if (existing === undefined) throw noMessage(chat.id, input.id)
      if (found.out !== true) throw cannotChange(chat.id, input.id)
      const closed: TelegramPoll = { ...existing, closed: true }
      data.polls[input.chat] = { ...(data.polls[input.chat] ?? {}), [input.id]: closed }
      return closed
    },
  }
  FAKE_STATE.set(port, {
    draft: (alias, chat) => copies.get(alias)?.drafts[chat],
    reaction: (alias, chat, id) => copies.get(alias)?.reactions[`${chat}:${id}`],
    queue: (alias, chat) => [...(copies.get(alias)?.scheduled[chat] ?? [])],
    members: (alias, chat) => [...(copies.get(alias)?.memberIds[chat] ?? [])],
    pinned: (alias, chat) => [...(copies.get(alias)?.pinned[chat] ?? [])],
    attachments: (alias, chat, messageId) =>
      (copies.get(alias)?.fileBytes[chat]?.[messageId] ?? []).map((bytes) => new Uint8Array(bytes)),
  })
  return port
}

/** The `send` calls the fake received, in order, for a test that asserts what was sent. */
export function sends(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "send")
}

/** The `download` calls the fake received, in order, for a test that asserts what was downloaded. */
export function downloads(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "download")
}

/** The `sendFiles` calls the fake received, in order, for a test that asserts what files were sent. */
export function fileSends(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "sendFiles")
}

/** The `edit` calls the fake received, in order, for a test that asserts what was edited. */
export function edits(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "edit")
}

/** The `remove` calls the fake received, in order, for a test that asserts what was removed. */
export function removals(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "remove")
}

/** The `markRead` calls the fake received, in order, for a test that asserts what was marked read. */
export function markReads(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "markRead")
}

/** The `saveDraft` calls the fake received, in order, for a test that asserts what was drafted. */
export function drafts(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "saveDraft")
}

/** The `react` calls the fake received, in order, for a test that asserts what reaction was set. */
export function reactionCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "react")
}

/** The draft saved in one chat of one alias, or undefined when there is none. */
export function draftOf(fake: FakeTelegram, alias: string, chat: string): string | undefined {
  return FAKE_STATE.get(fake)?.draft(alias, chat)
}

/** The signed-in user's own reaction on one message, or undefined when there is none. */
export function ownReaction(fake: FakeTelegram, alias: string, chat: string, id: number): string | undefined {
  return FAKE_STATE.get(fake)?.reaction(alias, chat, id)
}

/** The `schedule` calls the fake received, in order, for a test that asserts what was scheduled. */
export function schedules(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "schedule")
}

/** The `cancelScheduled` calls the fake received, in order, for a test that asserts what was cancelled. */
export function cancels(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "cancelScheduled")
}

/** The schedule queue of one chat of one alias now. */
export function queueOf(fake: FakeTelegram, alias: string, chat: string): readonly TelegramScheduled[] {
  return FAKE_STATE.get(fake)?.queue(alias, chat) ?? []
}

/** The `createPoll` calls the fake received, in order, for a test that asserts what was polled. */
export function pollCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "createPoll")
}

/** The `invite` calls the fake received, in order, for a test that asserts who was invited. */
export function inviteCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "invite")
}

/** The user ids in one group chat of one alias now. */
export function memberIdsOf(fake: FakeTelegram, alias: string, chat: string): readonly string[] {
  return FAKE_STATE.get(fake)?.members(alias, chat) ?? []
}

/** The `forward` calls the fake received, in order. */
export function forwards(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "forward")
}

/** The `pin` calls the fake received, in order. */
export function pinCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "pin")
}

/** The `unpin` calls the fake received, in order. */
export function unpinCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "unpin")
}

/** The `archive` calls the fake received, in order. */
export function archiveCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "archive")
}

/** The `closePoll` calls the fake received, in order. */
export function pollCloseCalls(fake: Pick<FakeTelegram, "calls">): readonly TelegramCall[] {
  return fake.calls.filter((call) => call.method === "closePoll")
}

/** The pinned message ids in one chat of one alias now. */
export function pinnedIdsOf(fake: FakeTelegram, alias: string, chat: string): readonly number[] {
  return FAKE_STATE.get(fake)?.pinned(alias, chat) ?? []
}

/** The stored attachment bytes of one message of one alias, without recording a provider call. */
export function attachmentBytesOf(fake: FakeTelegram, alias: string, chat: string, messageId: number): readonly Uint8Array[] {
  return FAKE_STATE.get(fake)?.attachments(alias, chat, messageId) ?? []
}
