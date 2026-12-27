import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { MtArgumentError, MtPeerNotFoundError, tl } from "@mtcute/core"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure, RefusalError } from "../../src/errors.ts"
import {
  FILE_DEADLINE_MS,
  chatIdOf,
  createAdapter,
  fileOf,
  markedIdOf,
  messageOf,
  pollOf,
  userOf,
} from "../../src/provider/adapter.ts"
import { requestMiddlewares, type LibraryClient } from "../../src/provider/client.ts"
import { createConnections, type Connections } from "../../src/provider/connections.ts"
import type { TelegramNote, TelegramPort } from "../../src/provider/port.ts"
import {
  alreadyMember,
  badFiles,
  badOffset,
  badPoll,
  badReaction,
  badScheduleTime,
  cannotBeInvited,
  cannotCancel,
  cannotChange,
  cannotInvite,
  cannotPoll,
  cannotSendFiles,
  cannotWrite,
  fileTooLarge,
  historyTooWide,
  mentionsTooWide,
  mustWait,
  needsSignIn,
  noChat,
  noFile,
  noMessage,
  noScheduled,
  noUser,
  scheduleFull,
} from "../../src/provider/telegram.ts"

const SESSION = "fake-session-1"
const REGISTRATION = { id: 1, hash: "0".repeat(32) }
const at = (iso: string): number => Math.floor(Date.parse(iso) / 1000)
const MARKER = "library-private-marker"
const METHODS = [
  "getMe",
  "resolvePeer",
  "iterDialogs",
  "findDialogs",
  "getHistory",
  "getMessages",
  "uploadFile",
  "downloadAsBuffer",
  "searchMessages",
  "searchGlobal",
  "getFolders",
  "getDiscussionMessage",
  "sendText",
  "sendMediaGroup",
  "editMessage",
  "deleteMessagesById",
  "readHistory",
  "saveDraft",
  "sendReaction",
  "getAllScheduledMessages",
  "deleteScheduledMessages",
  "sendMedia",
  "getPollResults",
  "addChatMembers",
  "startUpdatesLoop",
  "stopUpdatesLoop",
  "destroy",
] as const
type StubMethod = (typeof METHODS)[number]
type Handler = (...args: unknown[]) => unknown

interface Stub {
  readonly client: LibraryClient
  readonly calls: readonly { readonly method: StubMethod; readonly args: readonly unknown[] }[]
  readonly listeners: () => number
  callsOf(method: StubMethod): readonly { readonly method: StubMethod; readonly args: readonly unknown[] }[]
  emit(message: unknown): void
}

function asyncIterableOf<T>(items: readonly T[]): AsyncIterableIterator<T> {
  return (async function* () {
    for (const item of items) yield item
  })()
}

function paginated<T>(
  items: readonly T[],
  next?: unknown,
  total = items.length,
): T[] & { readonly total: number; readonly next?: unknown } {
  const result = [...items] as T[] & { readonly total: number; readonly next?: unknown }
  ;(result as { total: number }).total = total
  const last = items.at(-1)
  const computed =
    next ??
    (last !== undefined && typeof last === "object" && last !== null && "id" in last
      ? (last as { readonly id?: unknown }).id
      : undefined)
  if (computed !== undefined) (result as { next?: unknown }).next = computed
  return result
}

function stubClient(options: { readonly handlers?: Partial<Record<StubMethod, Handler>>; readonly dialogs?: readonly unknown[] } = {}): Stub {
  const calls: Array<{ readonly method: StubMethod; readonly args: readonly unknown[] }> = []
  const listeners = new Set<(message: unknown) => void>()
  const emitter = {
    get length() {
      return listeners.size
    },
    add(listener: (message: unknown) => void) {
      listeners.add(listener)
    },
    remove(listener: (message: unknown) => void) {
      listeners.delete(listener)
    },
    emit(message: unknown) {
      for (const listener of [...listeners]) listener(message)
    },
  }
  const defaults: Record<StubMethod, Handler> = {
    getMe: () => userPeer({ id: 1000001, firstName: "Ana", lastName: "Example", username: "anaexample" }),
    resolvePeer: () => ({ _: "inputPeerSelf" }),
    iterDialogs: () => asyncIterableOf(options.dialogs ?? []),
    findDialogs: () => [],
    getHistory: () => paginated([]),
    getMessages: () => [],
    uploadFile: (params) => {
      const held = params as { readonly file?: unknown; readonly fileName?: unknown }
      const bytes = held.file instanceof Uint8Array ? held.file : new Uint8Array()
      return {
        inputFile: { _: "inputFile", id: 1, parts: 1, name: String(held.fileName ?? ""), md5Checksum: "" },
        size: bytes.length,
        mime: "application/octet-stream",
      }
    },
    downloadAsBuffer: () => new Uint8Array(),
    searchMessages: () => paginated([]),
    searchGlobal: () => paginated([]),
    getFolders: () => ({ filters: [] }),
    getDiscussionMessage: () => null,
    sendText: () => ({ id: 9, date: new Date("2026-12-16T10:00:00Z") }),
    sendMediaGroup: () => [],
    editMessage: () => ({ editDate: new Date("2026-12-16T10:00:00Z"), date: new Date("2026-12-15T10:00:00Z") }),
    deleteMessagesById: () => undefined,
    readHistory: () => undefined,
    saveDraft: () => undefined,
    sendReaction: () => null,
    getAllScheduledMessages: () => [],
    deleteScheduledMessages: () => undefined,
    sendMedia: () => ({ id: 12, date: new Date("2026-12-16T10:00:00Z") }),
    getPollResults: () => pollPayload(),
    addChatMembers: () => [],
    startUpdatesLoop: () => undefined,
    stopUpdatesLoop: () => undefined,
    destroy: () => undefined,
  }
  const handlers: Record<StubMethod, Handler> = { ...defaults, ...options.handlers }
  const object: Record<string, unknown> = { onNewMessage: emitter }
  for (const method of METHODS) {
    if (method === "iterDialogs") {
      object[method] = (params: unknown) => {
        calls.push({ method, args: [params] })
        return handlers[method](params)
      }
    } else {
      object[method] = async (...args: unknown[]) => {
        calls.push({ method, args })
        return await handlers[method](...args)
      }
    }
  }
  return {
    client: object as unknown as LibraryClient,
    calls,
    listeners: () => listeners.size,
    callsOf: (method) => calls.filter((call) => call.method === method),
    emit(message) {
      emitter.emit(message)
    },
  }
}

function userPeer(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    type: "user",
    id: 2000101,
    firstName: "Kai",
    lastName: "Example",
    username: "kaiexample",
    isSelf: false,
    isBot: false,
    ...overrides,
  }
}

function chatPeer(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    type: "chat",
    id: -4000303,
    chatType: "group",
    title: "Project Alpha",
    username: "alpha_group",
    membersCount: 3,
    isForum: false,
    isCreator: false,
    isAdmin: false,
    isBanned: false,
    permissions: null,
    defaultPermissions: null,
    adminRights: null,
    ...overrides,
  }
}

function dialogOf(peer: Record<string, unknown>, extra: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    peer,
    unreadCount: 0,
    unreadMentionsCount: 0,
    lastMessage: null,
    ...extra,
  }
}

function libraryDialogs(
  unpinned: readonly unknown[],
  mainPinned: readonly unknown[] = [],
  archivedPinned: readonly unknown[] = [],
): (params: unknown) => AsyncIterableIterator<unknown> {
  return (params) => {
    const held = params as { readonly archived?: string; readonly pinned?: string }
    if (held.pinned === "only") {
      return asyncIterableOf(held.archived === "exclude" ? mainPinned : archivedPinned)
    }
    return asyncIterableOf(unpinned)
  }
}

function messageOfStub(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: 7,
    date: new Date("2026-12-15T12:00:00Z"),
    editDate: null,
    isOutgoing: false,
    sender: userPeer({ id: 2000101 }),
    chat: userPeer({ id: 2000101 }),
    text: "Hello",
    replyToMessage: null,
    replies: null,
    isMention: false,
    media: null,
    ...overrides,
  }
}

function documentMedia(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    type: "document",
    fileName: "notes.pdf",
    mimeType: "application/pdf",
    fileSize: 2048,
    ...overrides,
  }
}

function pollPayload(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    question: "Which day?",
    answers: [
      { text: "Monday", result: { voters: 2 } },
      { text: "Tuesday", result: { voters: 1 } },
    ],
    results: { totalVoters: 3 },
    isClosed: false,
    isPublic: false,
    isQuiz: false,
    isMultiple: true,
    hideResultsUntilClose: false,
    ...overrides,
  }
}

function rpc(name: string, code = 400, extra: Readonly<Record<string, unknown>> = {}): Error {
  return Object.assign(new Error(MARKER), { code, text: name, ...extra })
}

function assertRefusal(error: unknown, expected: SourceError): void {
  assert.ok(error instanceof SourceError, `expected ${expected.message}, got ${String(error)}`)
  assert.equal(error.code, expected.code)
  assert.equal(error.what, expected.what)
  assert.equal(error.next, expected.next)
  assert.equal(error.message, expected.message)
  assert.equal(error.message.includes(MARKER), false)
  assert.equal(JSON.stringify({ ...error }).includes(MARKER), false)
}

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("the call answered")
}

async function withPort<T>(
  stub: Stub,
  action: (port: TelegramPort, connections: Connections) => Promise<T>,
  options: {
    readonly ended?: (alias: string) => void | Promise<void>
    readonly signedOut?: boolean
    readonly now?: () => number
  } = {},
): Promise<T> {
  const connections = createConnections({
    sessions: async () =>
      options.signedOut === true ? undefined : { session: SESSION, registration: REGISTRATION },
    open: () => stub.client,
    ...(options.ended === undefined ? {} : { ended: options.ended }),
  })
  try {
    const adapter = options.now === undefined ? createAdapter(connections) : createAdapter(connections, { now: options.now })
    return await action(adapter, connections)
  } finally {
    await connections.dispose()
  }
}

test("adapter conversions keep plain data and never build a name from a phone number", () => {
  assert.equal(chatIdOf(-1000000500000001), "-1000000500000001")
  assert.equal(markedIdOf("-1000000500000001"), -1000000500000001)
  assert.equal(markedIdOf("2000101"), 2000101)
  for (const bad of ["", "0", "+1", "1.5", "abc", "-0", "99999999999999999999"]) {
    assert.equal(markedIdOf(bad), undefined, bad)
  }
  assert.deepEqual(userOf(userPeer({ id: 1000001, firstName: "Ana", lastName: "Example", username: "anaexample" }) as never), {
    id: "1000001",
    name: "Ana Example",
    username: "anaexample",
  })
  assert.deepEqual(userOf(userPeer({ id: 1000002, firstName: "Bo", lastName: null, username: null }) as never), {
    id: "1000002",
    name: "Bo",
  })
  assert.deepEqual(
    userOf(
      userPeer({
        id: 1000003,
        firstName: "",
        lastName: "",
        username: "",
        phoneNumber: "+9996610001",
      }) as never,
    ),
    { id: "1000003", name: "" },
  )

  assert.deepEqual(fileOf(documentMedia() as never), {
    kind: "document",
    name: "notes.pdf",
    mime: "application/pdf",
    size: 2048,
  })
  assert.deepEqual(fileOf({ type: "photo", fileSize: 1024 } as never), { kind: "photo", size: 1024 })
  assert.deepEqual(fileOf({ type: "audio", fileName: "a.mp3", mimeType: "audio/mpeg", fileSize: 12 } as never), {
    kind: "audio",
    name: "a.mp3",
    mime: "audio/mpeg",
    size: 12,
  })
  assert.deepEqual(fileOf({ type: "voice", fileName: null, mimeType: "audio/ogg", fileSize: 5 } as never), {
    kind: "voice",
    mime: "audio/ogg",
    size: 5,
  })
  assert.deepEqual(fileOf({ type: "video", isAnimation: true, fileName: "a.mp4", mimeType: "video/mp4", fileSize: 8 } as never), {
    kind: "animation",
    name: "a.mp4",
    mime: "video/mp4",
    size: 8,
  })
  assert.deepEqual(fileOf({ type: "video", isRound: true, fileName: "a.mp4", mimeType: "video/mp4" } as never), {
    kind: "video_note",
    name: "a.mp4",
    mime: "video/mp4",
  })
  assert.deepEqual(fileOf({ type: "sticker", fileName: null, mimeType: "image/webp", fileSize: 3 } as never), {
    kind: "sticker",
    mime: "image/webp",
    size: 3,
  })
  assert.equal(fileOf({ type: "poll" } as never), undefined)
  assert.equal(fileOf(null as never), undefined)

  const held = messageOf(
    messageOfStub({
      chat: chatPeer(),
      date: new Date("2026-12-15T12:00:00Z"),
      editDate: new Date("2026-12-15T12:30:00Z"),
      isOutgoing: true,
      text: "The caption",
      replyToMessage: { id: 3, threadId: 1 },
      replies: { count: 4 },
      isMention: true,
      media: documentMedia(),
    }) as never,
  )
  assert.deepEqual(held, {
    chatId: "-4000303",
    id: 7,
    date: at("2026-12-15T12:00:00Z"),
    editedAt: at("2026-12-15T12:30:00Z"),
    out: true,
    from: { id: "2000101", name: "Kai Example", username: "kaiexample" },
    text: "The caption",
    replyToId: 3,
    threadId: 1,
    replies: 4,
    mentioned: true,
    files: [{ kind: "document", name: "notes.pdf", mime: "application/pdf", size: 2048 }],
  })
  const empty = messageOf(messageOfStub({ sender: { type: "anonymous" }, media: { type: "poll" } }) as never)
  assert.equal(empty.from, undefined)
  assert.deepEqual(empty.files, [])
  assert.equal(empty.editedAt, undefined)
  assert.equal(empty.replyToId, undefined)
  assert.equal(empty.threadId, undefined)
  assert.equal(empty.replies, undefined)

  assert.deepEqual(pollOf(pollPayload() as never), {
    question: "Which day?",
    options: [
      { text: "Monday", voters: 2 },
      { text: "Tuesday", voters: 1 },
    ],
    totalVoters: 3,
    closed: false,
    multiple: true,
    anonymous: true,
    quiz: false,
  })
  assert.deepEqual(
    pollOf(pollPayload({ answers: [{ text: "Monday", result: undefined }], results: undefined }) as never),
    {
      question: "Which day?",
      options: [{ text: "Monday" }],
      closed: false,
      multiple: true,
      anonymous: true,
      quiz: false,
    },
  )
  assert.deepEqual(
    pollOf({
      question: "Getters only",
      answers: [{ text: "Yes", voters: 4 }],
      voters: 4,
      isClosed: true,
      isPublic: true,
      isQuiz: false,
      isMultiple: false,
      hideResultsUntilClose: false,
    } as never),
    {
      question: "Getters only",
      options: [{ text: "Yes", voters: 4 }],
      totalVoters: 4,
      closed: true,
      multiple: false,
      anonymous: false,
      quiz: false,
    },
  )
  assert.equal(
    pollOf({
      question: "Hidden getters",
      answers: [{ text: "Yes", voters: 4 }],
      voters: 4,
      isClosed: false,
      isPublic: false,
      isQuiz: false,
      isMultiple: false,
      hideResultsUntilClose: true,
    } as never).totalVoters,
    undefined,
  )
})

test("adapter gives a direct reply in a non-forum supergroup the replied message's thread id", () => {
  const supergroup = chatPeer({ chatType: "supergroup", isForum: false })
  const direct = messageOf(
    messageOfStub({
      chat: supergroup,
      replyToMessage: { id: 3, threadId: null, origin: "same_chat" },
    }) as never,
  )
  assert.equal(direct.replyToId, 3)
  assert.equal(direct.threadId, 3)

  const nested = messageOf(
    messageOfStub({
      chat: supergroup,
      replyToMessage: { id: 5, threadId: 3, origin: "same_chat" },
    }) as never,
  )
  assert.equal(nested.replyToId, 5)
  assert.equal(nested.threadId, 3)

  const cases: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ["a basic group", chatPeer({ chatType: "group" }), "same_chat"],
    ["a private chat", userPeer({ id: 2000101 }), "same_chat"],
    ["a channel", chatPeer({ chatType: "channel" }), "same_chat"],
    ["a gigagroup", chatPeer({ chatType: "gigagroup" }), "same_chat"],
    ["a forum supergroup", chatPeer({ chatType: "supergroup", isForum: true }), "same_chat"],
    ["another chat", chatPeer({ chatType: "supergroup", isForum: false }), "other_chat"],
  ]
  for (const [name, chat, origin] of cases) {
    const held = messageOf(
      messageOfStub({
        chat,
        replyToMessage: { id: 3, threadId: null, origin },
      }) as never,
    )
    assert.equal(held.replyToId, 3, name)
    assert.equal(held.threadId, undefined, name)
  }

  const throwingChat = messageOfStub({
    replyToMessage: { id: 3, threadId: null, origin: "same_chat" },
  })
  Object.defineProperty(throwingChat, "chat", {
    get(): never {
      throw new Error("no chat")
    },
  })
  const thrown = messageOf(throwingChat as never)
  assert.equal(thrown.replyToId, 3)
  assert.equal(thrown.threadId, undefined)
})

test("adapter maps a missing session, stopped signals, ended sessions and hidden library errors", async () => {
  const stub = stubClient()
  await withPort(
    stub,
    async (port) => {
      assertRefusal(await refusalOf(() => port.user("work")), needsSignIn("work"))
      assert.equal(stub.calls.length, 0)
    },
    { signedOut: true },
  )

  const controller = new AbortController()
  controller.abort()
  const stoppedStub = stubClient()
  await withPort(stoppedStub, async (port) => {
    const error = await refusalOf(() => port.user("work", controller.signal))
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "the call was stopped")
    assert.equal(stoppedStub.callsOf("getMe").length, 0)
  })

  const thrown = stubClient({ handlers: { getMe: () => { throw rpc("SOME_NEW_REFUSAL") } } })
  await withPort(thrown, async (port) => {
    const error = await refusalOf(() => port.user("work"))
    assert.ok(error instanceof RefusalError)
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "Telegram refused the call (SOME_NEW_REFUSAL)")
    assert.equal(error.message.includes(MARKER), false)
  })

  let ended = 0
  let opens = 0
  const gone = stubClient({
    handlers: {
      getMe: () => {
        throw rpc("AUTH_KEY_UNREGISTERED", 401)
      },
    },
  })
  const connections = createConnections({
    sessions: async () => ({ session: SESSION, registration: REGISTRATION }),
    ended: () => {
      ended += 1
    },
    open: () => {
      opens += 1
      return gone.client
    },
  })
  try {
    const port = createAdapter(connections)
    assertRefusal(await refusalOf(() => port.user("work")), needsSignIn("work"))
    assert.equal(ended, 1)
    assert.equal(gone.callsOf("destroy").length, 1)
    assertRefusal(await refusalOf(() => port.user("work")), needsSignIn("work"))
    assert.equal(ended, 1)
    assert.equal(opens, 1)
  } finally {
    await connections.dispose()
  }
})

test("adapter maps user, chats and chat through findDialogs with the port's chat shape", async () => {
  const peers = [
    dialogOf(userPeer({ id: 2000101 }), {
      unreadCount: 2,
      unreadMentionsCount: 1,
      lastMessage: { date: new Date("2026-12-16T09:00:00Z") },
    }),
    dialogOf(userPeer({ id: 1000001, firstName: "Ana", isSelf: true, username: null })),
    dialogOf(userPeer({ id: 3000202, firstName: "Reminder", lastName: "Bot", isBot: true, username: null })),
    dialogOf(chatPeer({ id: -1000000600000002, chatType: "channel", title: "Announcements", username: null, membersCount: 5 })),
    dialogOf(chatPeer({ id: -1000000500000002, chatType: "supergroup", isForum: true, membersCount: 20 })),
    dialogOf(
      chatPeer({
        permissions: { canSendMessages: false, canSendMedia: false, canSendFiles: false, canInviteUsers: false },
      }),
    ),
  ]
  const stub = stubClient({
    dialogs: peers,
    handlers: {
      findDialogs: (input) => {
        const found = peers[0]
        if ((input === 2000101 || input === "kaiexample") && found !== undefined) return [found]
        throw new MtPeerNotFoundError(`peer ${String(input)} not found`)
      },
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual(await port.user("work"), {
      id: "1000001",
      name: "Ana Example",
      username: "anaexample",
    })
    const before = await port.chats("work", { limit: 1 })
    assert.equal(before.chats.length, 1)
    assert.ok(before.next !== undefined)
    const page = await port.chats("work", { limit: 2, offset: before.next })
    assert.deepEqual(stub.callsOf("iterDialogs")[1]?.args[0], { limit: 4, archived: "keep" })
    assert.equal(page.chats.length, 2)
    assert.equal(page.chats[0]?.id, "1000001")
    assert.equal(page.chats[0]?.kind, "self")
    assert.equal(page.chats[0]?.title, "Saved Messages")
    assert.equal(page.chats[0]?.username, undefined)
    assert.equal(page.chats[1]?.kind, "bot")
    assert.equal(typeof page.next, "string")

    const first = await port.chat("work", { id: "2000101" })
    assert.equal(first?.username, "kaiexample")
    assert.equal(first?.unread, 2)
    assert.equal(first?.mentions, 1)
    assert.equal(first?.lastMessageAt, at("2026-12-16T09:00:00Z"))
    assert.equal(await port.chat("work", { id: "999999" }), undefined)
    assert.equal(await port.chat("work", { id: "not-an-id" }), undefined)
    const byName = await port.chat("work", { username: "kaiexample" })
    assert.equal(byName?.id, "2000101")
    assert.deepEqual(stub.callsOf("findDialogs").map((call) => call.args[0]), [2000101, 999999, "kaiexample"])
    assertRefusal(await refusalOf(() => port.chats("work", { limit: 1, offset: "bad" })), badOffset())

    for (const [index, kind, title] of [
      [3, "channel", "Announcements"],
      [4, "supergroup", "Project Alpha"],
      [5, "group", "Project Alpha"],
    ] as const) {
      const chat = await port.chat("work", { id: String(index) })
      assert.equal(chat, undefined)
      const all = await port.chats("work", { limit: 10 })
      const held = all.chats[index]
      assert.equal(held?.kind, kind)
      assert.equal(held?.title, title)
      if (index === 3) {
        assert.equal(held?.canSend, false)
        assert.equal(held?.canInvite, false)
      } else if (index === 4) {
        assert.equal(held?.forum, true)
        assert.equal(held?.members, 20)
      } else {
        assert.equal(held?.canSend, false)
        assert.equal(held?.canSendFiles, false)
        assert.equal(held?.canInvite, false)
      }
    }
  })
})

test("adapter maps every library chat type explicitly and guards a value the library does not produce today", async () => {
  const types = ["group", "supergroup", "channel", "gigagroup", "monoforum", "community", "mystery"]
  const dialogs = types.map((chatType, index) =>
    dialogOf(chatPeer({ id: -4000390 - index, chatType, title: `Chat ${index}` }), {
      lastMessage: { date: new Date("2026-12-16T09:00:00Z") },
    }),
  )
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs(dialogs),
    },
  })
  await withPort(stub, async (port) => {
    const page = await port.chats("work", { limit: 20 })
    assert.deepEqual(page.chats.map((chat) => chat.kind), [
      "group",
      "supergroup",
      "channel",
      "channel",
      "channel",
      "channel",
      "channel",
    ])
  })
})

test("adapter mentions maps a chat whose chatType getter throws through failureOf without the library message", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const throwingPeer = {
    ...chatPeer({ id: -4000395, title: "Throwing" }),
    get chatType(): never {
      throw new MtArgumentError(MARKER)
    },
  }
  const dialog = dialogOf(throwingPeer, { lastMessage: { date: new Date("2026-12-16T09:00:00Z") } })
  const expected = failure(
    "SCHEMA_VIOLATION",
    "this plugin sent Telegram something it would not take",
    "Try again, then tell the person if it repeats.",
  )
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
    },
  })
  await withPort(stub, async (port) => {
    assertRefusal(await refusalOf(() => port.mentions("work", { since, limit: 10 })), expected)
    assertRefusal(await refusalOf(() => port.chats("work", { limit: 10 })), expected)
  })
})

test("adapter history, newer and message filter, sort and paginate as the port promises", async () => {
  const messages = [
    messageOfStub({ id: 5, date: new Date("2026-12-15T10:00:00Z"), sender: userPeer({ id: 2000101 }) }),
    messageOfStub({ id: 6, date: new Date("2026-12-15T11:00:00Z"), sender: userPeer({ id: 2000102, firstName: "Sam" }) }),
    messageOfStub({ id: 7, date: new Date("2026-12-15T12:00:00Z"), sender: userPeer({ id: 2000101 }) }),
  ]
  const fillers = Array.from({ length: 98 }, (_, index) =>
    messageOfStub({
      id: 4000 - index,
      date: new Date("2026-12-15T09:00:00Z"),
      sender: userPeer({ id: 2000102 }),
    }),
  )
  const pages = [
    paginated([messages[0], messages[1], ...fillers], { id: 5, date: 0 }, 101),
    paginated([messages[2]], undefined, 101),
  ]
  let pageIndex = 0
  const stub = stubClient({
    handlers: {
      getHistory: (_peer, params) => {
        if ((params as { readonly reverse?: boolean; readonly offset?: unknown })?.reverse === true) {
          return paginated([messages[0], messages[1], messages[2]])
        }
        const page = pages[pageIndex] ?? paginated([])
        pageIndex += 1
        return page
      },
      getMessages: (_peer, id) => (id === 7 ? [messages[2]] : id === 404 ? [null] : [null]),
    },
  })
  const since = at("2026-12-15T00:00:00Z")
  const until = at("2026-12-15T23:59:59Z")
  await withPort(stub, async (port) => {
    const history = await port.history("work", {
      chat: "-4000303",
      limit: 5,
      beforeId: 9,
      afterId: 2,
      since,
      until,
      fromId: "2000101",
    })
    assert.equal(history.length, 2)
    assert.deepEqual(history.map((message) => message.id), [7, 5])
    assert.equal(stub.callsOf("getHistory")[0]?.args[0], -4000303)
    const firstCall = stub.callsOf("getHistory")[0]?.args[1] as Record<string, unknown>
    assert.equal(firstCall["maxId"], 9)
    assert.equal(firstCall["minId"], 2)
    assert.equal(firstCall["limit"], 100)
    assert.deepEqual(firstCall["offset"], { id: 0, date: until + 1 })
    assert.equal(stub.callsOf("getHistory").length, 2)
    const secondCall = stub.callsOf("getHistory")[1]?.args[1] as Record<string, unknown>
    assert.deepEqual(secondCall["offset"], { id: 5, date: 0 })

    const newer = await port.newer("work", { chat: "-4000303", limit: 2, afterId: 5 })
    assert.deepEqual(newer.map((message) => message.id), [6, 7])
    const newerCall = stub.callsOf("getHistory")[2]?.args[1] as Record<string, unknown>
    assert.equal(newerCall["reverse"], true)
    assert.deepEqual(newerCall["offset"], { id: 6, date: 0 })

    const sinceTime = at("2026-12-15T12:00:00Z")
    const sinceMessages = await port.newer("work", { chat: "-4000303", limit: 3, since: sinceTime })
    assert.deepEqual(sinceMessages.map((message) => message.id), [7])
    const sinceCall = stub.callsOf("getHistory")[3]?.args[1] as Record<string, unknown>
    assert.deepEqual(sinceCall["offset"], { id: 0, date: sinceTime })

    const outOfOrder = stubClient({
      handlers: {
        getHistory: () =>
          paginated([
            messageOfStub({ id: 7, date: new Date("2026-12-15T11:00:00Z") }),
            messageOfStub({ id: 6, date: new Date("2026-12-15T12:00:00Z") }),
            messageOfStub({ id: 5, date: new Date("2026-12-15T10:00:00Z") }),
          ]),
      },
    })
    await withPort(outOfOrder, async (outPort) => {
      const byId = await outPort.newer("work", { chat: "-4000303", limit: 2, afterId: 5 })
      assert.deepEqual(byId.map((message) => message.id), [6, 7])
      const fromSince = await outPort.newer("work", { chat: "-4000303", limit: 2, since: sinceTime })
      assert.deepEqual(fromSince.map((message) => message.id), [6, 7])
    })

    const one = await port.message("work", { chat: "-4000303", id: 7 })
    assert.equal(one?.id, 7)
    assert.equal(await port.message("work", { chat: "-4000303", id: 404 }), undefined)
    assert.equal(await port.message("work", { chat: "-4000303", id: 405 }), undefined)
  })
})

test("adapter download checks the index, declared size and byte count and passes the signal", async () => {
  const media = documentMedia({ fileSize: 4 })
  const bytes = new Uint8Array([1, 2, 3, 4])
  const controller = new AbortController()
  const signal = controller.signal
  const stub = stubClient({
    handlers: {
      getMessages: (_peer, id) => {
        if (id === 1) return [messageOfStub({ media })]
        if (id === 2) return [messageOfStub({ media: { type: "poll" } })]
        return [null]
      },
      downloadAsBuffer: (location, params) => {
        assert.equal(location, media)
        const held = params as { readonly limit?: number; readonly fileSize?: number; readonly abortSignal?: AbortSignal }
        assert.equal(held.limit, undefined)
        assert.equal(held.fileSize, 4)
        const abort = held.abortSignal
        assert.ok(abort instanceof AbortSignal)
        assert.equal(abort.aborted, signal.aborted)
        return bytes
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 4 }, signal)
    assert.notEqual(answer, bytes)
    assert.deepEqual([...answer], [1, 2, 3, 4])
    const call = stub.callsOf("downloadAsBuffer")[0]
    const passed = call?.args[1] as { readonly limit?: number; readonly fileSize?: number; readonly abortSignal?: AbortSignal }
    assert.equal(passed.limit, undefined)
    assert.equal(passed.fileSize, 4)
    assert.ok(passed.abortSignal instanceof AbortSignal)
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 3 })),
      fileTooLarge(3),
    )
    assert.equal(stub.callsOf("downloadAsBuffer").length, 1)
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 2, index: 0, maxBytes: 10 })),
      noFile("-4000303", 2, 0),
    )
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 3, index: 0, maxBytes: 10 })),
      noMessage("-4000303", 3),
    )
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 1, index: 1, maxBytes: 10 })),
      noFile("-4000303", 1, 1),
    )
  })

  const oversize = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ media: { type: "photo" } })],
      downloadAsBuffer: () => new Uint8Array([1, 2, 3]),
    },
  })
  await withPort(oversize, async (port) => {
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 2 })),
      fileTooLarge(2),
    )
  })

  const failure = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ media })],
      downloadAsBuffer: () => {
        throw rpc("FILE_TOO_BIG")
      },
    },
  })
  await withPort(failure, async (port) => {
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 100 })),
      fileTooLarge(100),
    )
  })
})

test("adapter search and thread map their library calls and cursors", async () => {
  const first = messageOfStub({ id: 8, date: new Date("2026-12-15T12:00:00Z"), isMention: true, text: "Ana, code?" })
  const second = messageOfStub({ id: 9, date: new Date("2026-12-15T13:00:00Z"), isMention: true, text: "Code again" })
  const other = messageOfStub({ id: 10, date: new Date("2026-12-15T14:00:00Z"), isMention: false, text: "No mention" })
  const since = at("2026-12-15T00:00:00Z")
  const until = at("2026-12-15T23:59:59Z")
  const stub = stubClient({
    handlers: {
      searchMessages: (params) => {
        const held = params as {
          readonly chatId?: unknown
          readonly fromUser?: unknown
          readonly minDate?: unknown
          readonly maxDate?: unknown
          readonly threadId?: unknown
          readonly offset?: number
          readonly limit?: number
        }
        assert.equal(held.chatId, -4000303)
        if (held.threadId === 7) return paginated([first, second, other])
        assert.equal(held.fromUser, 2000101)
        assert.equal(held.minDate, since * 1000)
        assert.equal(held.maxDate, until * 1000)
        const base = [second, first]
        const items = base
          .filter((message) => held.offset === undefined || (message.id as number) < held.offset)
          .slice(0, held.limit ?? 100)
        return paginated(items, undefined, base.length)
      },
      searchGlobal: (params) => {
        const held = params as { readonly query?: unknown; readonly offset?: unknown }
        assert.equal(held.query, "code")
        if (held.offset !== undefined) return paginated([], undefined, 2)
        return paginated([second, first], { rate: 0, peer: { _: "inputPeerEmpty" }, id: first.id }, 2)
      },
      getDiscussionMessage: (params) => {
        assert.deepEqual(params, { chatId: -4000303, message: 7 })
        return null
      },
    },
  })
  await withPort(stub, async (port) => {
    const chatSearch = await port.search("work", {
      query: "code",
      chat: "-4000303",
      fromId: "2000101",
      since,
      until,
      limit: 1,
    })
    assert.equal(chatSearch.messages.length, 1)
    assert.equal(chatSearch.messages[0]?.id, 9)
    const chatNext = chatSearch.next
    assert.ok(chatNext !== undefined)
    const secondPage = await port.search("work", {
      query: "code",
      chat: "-4000303",
      fromId: "2000101",
      since,
      until,
      limit: 1,
      offset: chatNext,
    })
    assert.equal(secondPage.messages[0]?.id, 8)
    assert.equal(secondPage.next, undefined)

    const global = await port.search("work", {
      query: "code",
      since,
      until,
      limit: 2,
    })
    assert.equal(global.messages.length, 2)
    assert.deepEqual(global.messages.map((message) => message.id), [9, 8])
    assertRefusal(
      await refusalOf(() => port.search("work", { query: "code", fromId: "2000101", limit: 1 })),
      failure("INPUT_INVALID", "search across every chat cannot filter by sender", "Pass a chat with the sender filter."),
    )

    const thread = await port.thread("work", { chat: "-4000303", rootId: 7, limit: 2 })
    assert.equal(thread.length, 2)
    const threadCall = stub.callsOf("searchMessages").at(-1)?.args[0] as Record<string, unknown>
    assert.equal(threadCall["query"], "")
    assert.equal(threadCall["chatId"], -4000303)
    assert.equal(threadCall["threadId"], 7)
    assert.equal(threadCall["limit"], 2)
  })
})

test("adapter mentions ignores a quiet pinned chat first and searches active groups by recency", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const groupPeer = chatPeer({ id: -4000310, title: "Group Ten" })
  const superPeer = chatPeer({ id: -1000000500000311, chatType: "supergroup", title: "Super Eleven" })
  const privatePeer = userPeer({ id: 2000199 })
  const channelPeer = chatPeer({ id: -1000000600000312, chatType: "channel", title: "Channel Twelve" })
  const quietPinned = dialogOf(chatPeer({ id: -4000320, title: "Quiet Pinned" }), {
    lastMessage: { date: new Date("2026-12-14T00:00:00Z") },
  })
  const dialogs = [
    dialogOf(groupPeer, { lastMessage: { date: new Date("2026-12-16T10:00:00Z") } }),
    dialogOf(privatePeer, { lastMessage: { date: new Date("2026-12-16T09:00:00Z") } }),
    dialogOf(superPeer, { lastMessage: { date: new Date("2026-12-16T08:00:00Z") } }),
    dialogOf(channelPeer, { lastMessage: { date: new Date("2026-12-16T07:00:00Z") } }),
    dialogOf(chatPeer({ id: -4000313 }), { lastMessage: { date: new Date("2026-12-14T23:59:59Z") } }),
    dialogOf(chatPeer({ id: -4000314 }), { lastMessage: { date: new Date("2026-12-15T00:00:00Z") } }),
  ]
  const mentionGroup = messageOfStub({
    id: 21,
    date: new Date("2026-12-16T09:30:00Z"),
    chat: groupPeer,
    isMention: true,
  })
  const mentionSuper = messageOfStub({
    id: 22,
    date: new Date("2026-12-16T09:45:00Z"),
    chat: superPeer,
    isMention: true,
  })
  const notMention = messageOfStub({ id: 23, date: new Date("2026-12-16T09:50:00Z"), chat: superPeer, isMention: false })
  const searchCalls: Record<string, unknown>[] = []
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs(dialogs, [quietPinned]),
      searchMessages: (params) => {
        const held = params as Record<string, unknown>
        searchCalls.push(held)
        assert.equal(held["query"], "")
        assert.equal((held["filter"] as { readonly _?: unknown })._, "inputMessagesFilterMyMentions")
        assert.equal(held["minDate"], since * 1000)
        assert.equal(held["limit"], 100)
        if (held["chatId"] === groupPeer["id"]) return paginated([mentionGroup])
        if (held["chatId"] === superPeer["id"]) return paginated([notMention, mentionSuper])
        return paginated([])
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 10 })
    assert.deepEqual(stub.callsOf("iterDialogs").map((call) => call.args[0]), [
      { archived: "keep", pinned: "exclude" },
      { archived: "exclude", pinned: "only" },
      { archived: "only", pinned: "only" },
    ])
    assert.deepEqual(searchCalls.map((call) => call["chatId"]), [groupPeer["id"], superPeer["id"]])
    assert.equal(new Set(searchCalls.map((call) => call["chatId"])).size, 2)
    assert.deepEqual(answer.messages.map((message) => message.id), [22, 21])
    assert.equal(answer.messages.every((message) => message.mentioned && message.date >= since), true)
    assert.equal(answer.next, undefined)
  })
})

test("adapter mentions searches a pinned main-list group with a mention and answers it", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const pinnedPeer = chatPeer({ id: -4000321, title: "Pinned Main" })
  const pinnedDialog = dialogOf(pinnedPeer, { lastMessage: { date: new Date("2026-12-16T11:00:00Z") } })
  const searched: number[] = []
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([], [pinnedDialog]),
      searchMessages: (params) => {
        const chatId = (params as { readonly chatId: number }).chatId
        searched.push(chatId)
        return paginated([
          messageOfStub({ id: 60, date: new Date("2026-12-16T10:00:00Z"), chat: pinnedPeer, isMention: true }),
        ])
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 10 })
    assert.deepEqual(searched, [pinnedPeer["id"]])
    assert.deepEqual(answer.messages.map((message) => message.id), [60])
    assert.equal(answer.next, undefined)
    assert.deepEqual(stub.callsOf("iterDialogs").map((call) => call.args[0]), [
      { archived: "keep", pinned: "exclude" },
      { archived: "exclude", pinned: "only" },
      { archived: "only", pinned: "only" },
    ])
  })
})

test("adapter mentions searches a pinned archived group with a mention and answers it", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const archivedPeer = chatPeer({ id: -4000325, title: "Pinned Archive" })
  const archivedDialog = dialogOf(archivedPeer, { lastMessage: { date: new Date("2026-12-16T11:00:00Z") } })
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([], [], [archivedDialog]),
      searchMessages: (params) => {
        assert.equal((params as { readonly chatId: number }).chatId, archivedPeer["id"])
        return paginated([
          messageOfStub({ id: 62, date: new Date("2026-12-16T10:00:00Z"), chat: archivedPeer, isMention: true }),
        ])
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 10 })
    assert.deepEqual(answer.messages.map((message) => message.id), [62])
    assert.deepEqual(stub.callsOf("iterDialogs").map((call) => call.args[0]), [
      { archived: "keep", pinned: "exclude" },
      { archived: "exclude", pinned: "only" },
      { archived: "only", pinned: "only" },
    ])
  })
})

test("adapter mentions counts a pinned chat once towards the 20 candidate cap", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const main = Array.from({ length: 10 }, (_, index) =>
    dialogOf(chatPeer({ id: -4000700 - index, title: `Pinned ${index}` }), {
      lastMessage: { date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000) },
    }),
  )
  const archived = [
    main[0],
    ...Array.from({ length: 10 }, (_, index) =>
      dialogOf(chatPeer({ id: -4000710 - index, title: `Archive ${index}` }), {
        lastMessage: { date: new Date(Date.UTC(2026, 11, 16, 11, 0, 0) - index * 1000) },
      }),
    ),
  ]
  const searched: number[] = []
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([], main, archived),
      searchMessages: (params) => {
        searched.push((params as { readonly chatId: number }).chatId)
        return paginated([])
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 10 })
    assert.deepEqual(answer.messages, [])
    assert.equal(answer.next, undefined)
  })
  assert.equal(searched.length, 20)
  assert.equal(new Set(searched).size, 20)
})

test("adapter mentions skips a chat without a last message in the middle of the walk", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const noLast = dialogOf(chatPeer({ id: -4000322, title: "No Last" }))
  const activePeer = chatPeer({ id: -4000323, title: "Active" })
  const active = dialogOf(activePeer, { lastMessage: { date: new Date("2026-12-16T10:00:00Z") } })
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([noLast, active]),
      searchMessages: (params) => {
        assert.equal((params as { readonly chatId: number }).chatId, activePeer["id"])
        return paginated([
          messageOfStub({ id: 61, date: new Date("2026-12-16T09:00:00Z"), chat: activePeer, isMention: true }),
        ])
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 10 })
    assert.deepEqual(answer.messages.map((message) => message.id), [61])
  })
})

test("adapter mentions refuses more than 20 candidate chats without searching any", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const dialogs = Array.from({ length: 21 }, (_, index) =>
    dialogOf(chatPeer({ id: -4000500 - index, title: `Group ${index}` }), {
      lastMessage: { date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000) },
    }),
  )
  let searches = 0
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs(dialogs),
      searchMessages: () => {
        searches += 1
        return paginated([])
      },
    },
  })
  await withPort(stub, async (port) => {
    assertRefusal(await refusalOf(() => port.mentions("work", { since, limit: 10 })), mentionsTooWide())
  })
  assert.equal(searches, 0)
})

test("adapter mentions pages one chat in hundreds and answers 150 mentions once in order over three calls", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000330, title: "Busy" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = Array.from({ length: 150 }, (_, index) =>
    messageOfStub({
      id: 150 - index,
      date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000),
      chat: peer,
      isMention: true,
    }),
  )
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly limit: number; readonly offset?: number }
        assert.equal(held.limit, 100)
        const found = held.offset === undefined ? -1 : all.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(start, start + held.limit)
        const last = items.at(-1)
        return paginated(items, last?.id, all.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const first = await port.mentions("work", { since, limit: 50 })
    const second = await port.mentions("work", { since, limit: 50, ...(first.next === undefined ? {} : { offset: first.next }) })
    const third = await port.mentions("work", { since, limit: 50, ...(second.next === undefined ? {} : { offset: second.next }) })
    assert.ok(first.next !== undefined)
    assert.ok(second.next !== undefined)
    assert.equal(third.next, undefined)
    const ids = [...first.messages, ...second.messages, ...third.messages].map((message) => message.id)
    assert.equal(ids.length, 150)
    assert.equal(new Set(ids).size, 150)
    assert.deepEqual(
      ids,
      all.map((message) => message.id),
    )
  })
})

test("adapter mentions answers six mentions over three calls without dropping the tail when one new mention arrives", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000331, title: "Arrivals" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T13:00:00Z") } })
  const all = [
    messageOfStub({ id: 6, date: new Date("2026-12-16T12:00:05Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 5, date: new Date("2026-12-16T12:00:04Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 4, date: new Date("2026-12-16T12:00:03Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 3, date: new Date("2026-12-16T12:00:02Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 2, date: new Date("2026-12-16T12:00:01Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 1, date: new Date("2026-12-16T12:00:00Z"), chat: peer, isMention: true }),
  ]
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly limit: number; readonly offset?: number; readonly maxDate?: number }
        let visible = all
        if (held.maxDate !== undefined) {
          const maxSeconds = Math.floor(held.maxDate / 1000)
          visible = visible.filter((message) => Math.floor((message.date as Date).getTime() / 1000) < maxSeconds)
        }
        const found = held.offset === undefined ? -1 : visible.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = visible.slice(start, start + held.limit)
        const last = items.at(-1)
        return paginated(items, last?.id, visible.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const first = await port.mentions("work", { since, limit: 2 })
    assert.deepEqual(first.messages.map((message) => message.id), [6, 5])
    assert.ok(first.next !== undefined)
    all.unshift(messageOfStub({ id: 7, date: new Date("2026-12-16T13:00:00Z"), chat: peer, isMention: true }))
    const second = await port.mentions("work", { since, limit: 2, offset: first.next })
    assert.deepEqual(second.messages.map((message) => message.id), [4, 3])
    assert.ok(second.next !== undefined)
    const third = await port.mentions("work", { since, limit: 2, offset: second.next })
    assert.deepEqual(third.messages.map((message) => message.id), [2, 1])
    assert.equal(third.next, undefined)
    assert.deepEqual(
      [...first.messages, ...second.messages, ...third.messages].map((message) => message.id),
      [6, 5, 4, 3, 2, 1],
    )
  })
})

test("adapter mentions keeps interleaved chats stable with two new mentions between calls", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const firstPeer = chatPeer({ id: -4000370, title: "First" })
  const secondPeer = chatPeer({ id: -4000371, title: "Second" })
  const firstDialog = dialogOf(firstPeer, { lastMessage: { date: new Date("2026-12-16T12:00:10Z") } })
  const secondDialog = dialogOf(secondPeer, { lastMessage: { date: new Date("2026-12-16T12:00:09Z") } })
  const first = [
    messageOfStub({ id: 8, date: new Date("2026-12-16T12:00:08Z"), chat: firstPeer, isMention: true }),
    messageOfStub({ id: 6, date: new Date("2026-12-16T12:00:06Z"), chat: firstPeer, isMention: true }),
    messageOfStub({ id: 4, date: new Date("2026-12-16T12:00:04Z"), chat: firstPeer, isMention: true }),
    messageOfStub({ id: 2, date: new Date("2026-12-16T12:00:02Z"), chat: firstPeer, isMention: true }),
  ]
  const second = [
    messageOfStub({ id: 7, date: new Date("2026-12-16T12:00:07Z"), chat: secondPeer, isMention: true }),
    messageOfStub({ id: 5, date: new Date("2026-12-16T12:00:05Z"), chat: secondPeer, isMention: true }),
    messageOfStub({ id: 3, date: new Date("2026-12-16T12:00:03Z"), chat: secondPeer, isMention: true }),
    messageOfStub({ id: 1, date: new Date("2026-12-16T12:00:01Z"), chat: secondPeer, isMention: true }),
  ]
  const pageOf = (list: readonly Record<string, unknown>[], params: unknown) => {
    const held = params as { readonly limit: number; readonly offset?: number; readonly maxDate?: number }
    let visible = list
    if (held.maxDate !== undefined) {
      const maxSeconds = Math.floor(held.maxDate / 1000)
      visible = visible.filter((message) => Math.floor((message.date as Date).getTime() / 1000) < maxSeconds)
    }
    const found = held.offset === undefined ? -1 : visible.findIndex((message) => message.id === held.offset)
    const start = found === -1 ? 0 : found + 1
    const items = visible.slice(start, start + held.limit)
    const last = items.at(-1)
    return paginated(items, last?.id, visible.length)
  }
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([firstDialog, secondDialog]),
      searchMessages: (params) =>
        pageOf((params as { readonly chatId: number }).chatId === firstPeer["id"] ? first : second, params),
    },
  })
  await withPort(stub, async (port) => {
    const firstCall = await port.mentions("work", { since, limit: 2 })
    assert.deepEqual(firstCall.messages.map((message) => message.id), [8, 7])
    assert.ok(firstCall.next !== undefined)
    first.unshift(messageOfStub({ id: 10, date: new Date("2026-12-16T12:00:10Z"), chat: firstPeer, isMention: true }))
    second.unshift(messageOfStub({ id: 9, date: new Date("2026-12-16T12:00:09Z"), chat: secondPeer, isMention: true }))
    const secondCall = await port.mentions("work", { since, limit: 2, offset: firstCall.next })
    assert.deepEqual(secondCall.messages.map((message) => message.id), [6, 5])
    assert.ok(secondCall.next !== undefined)
    const thirdCall = await port.mentions("work", { since, limit: 2, offset: secondCall.next })
    assert.deepEqual(thirdCall.messages.map((message) => message.id), [4, 3])
    assert.ok(thirdCall.next !== undefined)
    const fourthCall = await port.mentions("work", { since, limit: 2, offset: thirdCall.next })
    assert.deepEqual(fourthCall.messages.map((message) => message.id), [2, 1])
    assert.equal(fourthCall.next, undefined)
    const answered = [
      ...firstCall.messages,
      ...secondCall.messages,
      ...thirdCall.messages,
      ...fourthCall.messages,
    ].map((message) => message.id)
    assert.deepEqual(answered, [8, 7, 6, 5, 4, 3, 2, 1])
  })
})

test("adapter mentions answers a final short page when the list does not end at the window", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000372, title: "Short" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = Array.from({ length: 5 }, (_, index) =>
    messageOfStub({
      id: 5 - index,
      date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000),
      chat: peer,
      isMention: true,
    }),
  )
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: () => paginated(all),
    },
  })
  await withPort(stub, async (port) => {
    const first = await port.mentions("work", { since, limit: 2 })
    assert.deepEqual(first.messages.map((message) => message.id), [5, 4])
    assert.ok(first.next !== undefined)
    const second = await port.mentions("work", { since, limit: 2, offset: first.next })
    assert.deepEqual(second.messages.map((message) => message.id), [3, 2])
    assert.ok(second.next !== undefined)
    const third = await port.mentions("work", { since, limit: 2, offset: second.next })
    assert.deepEqual(third.messages.map((message) => message.id), [1])
    assert.equal(third.next, undefined)
  })
})

test("adapter mentions passes the anchor's upper date bound on continuation calls", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000373, title: "Bound" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = [
    messageOfStub({ id: 3, date: new Date("2026-12-16T12:00:03Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 2, date: new Date("2026-12-16T12:00:02Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 1, date: new Date("2026-12-16T12:00:01Z"), chat: peer, isMention: true }),
  ]
  const calls: Array<{ readonly maxDate?: number }> = []
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly maxDate?: number }
        calls.push(held)
        return paginated(all)
      },
    },
  })
  await withPort(stub, async (port) => {
    const first = await port.mentions("work", { since, limit: 1 })
    assert.deepEqual(first.messages.map((message) => message.id), [3])
    assert.equal(calls[0]?.maxDate, undefined)
    assert.ok(first.next !== undefined)
    const second = await port.mentions("work", { since, limit: 1, offset: first.next })
    assert.deepEqual(second.messages.map((message) => message.id), [2])
    assert.equal(calls[1]?.maxDate, (at("2026-12-16T12:00:03Z") + 1) * 1000)
  })
})

test("adapter mentions does not refuse a full fifth page that already holds limit + 1 messages", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000374, title: "Fifth" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = Array.from({ length: 500 }, (_, index) =>
    messageOfStub({
      id: 500 - index,
      date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000),
      chat: peer,
      isMention: true,
    }),
  )
  let pages = 0
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly limit: number; readonly offset?: number }
        pages += 1
        const found = held.offset === undefined ? -1 : all.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(start, start + held.limit)
        const last = items.at(-1)
        return paginated(items, last?.id, all.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 499 })
    assert.equal(answer.messages.length, 499)
    assert.equal(answer.messages[0]?.id, 500)
    assert.equal(answer.messages.at(-1)?.id, 2)
    assert.ok(answer.next !== undefined)
  })
  assert.equal(pages, 5)
})

test("adapter mentions answers exactly 500 matching mentions over five full pages without refusing", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000375, title: "Exactly Five Hundred" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = Array.from({ length: 500 }, (_, index) =>
    messageOfStub({
      id: 500 - index,
      date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000),
      chat: peer,
      isMention: true,
    }),
  )
  let pages = 0
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly limit: number; readonly offset?: number }
        pages += 1
        const found = held.offset === undefined ? -1 : all.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(start, start + held.limit)
        const last = items.at(-1)
        return paginated(items, last?.id, all.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 500 })
    assert.equal(answer.messages.length, 500)
    assert.equal(answer.messages[0]?.id, 500)
    assert.equal(answer.messages.at(-1)?.id, 1)
    assert.equal(answer.next, undefined)
  })
  assert.equal(pages, 5)
})

test("adapter mentions orders same-second mentions in one chat by id over three calls", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000376, title: "Same Second" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const second = new Date("2026-12-16T12:00:00Z")
  const all = [
    messageOfStub({ id: 3, date: second, chat: peer, isMention: true }),
    messageOfStub({ id: 2, date: second, chat: peer, isMention: true }),
    messageOfStub({ id: 1, date: second, chat: peer, isMention: true }),
  ]
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly limit: number; readonly offset?: number }
        const found = held.offset === undefined ? -1 : all.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(start, start + held.limit)
        const last = items.at(-1)
        return paginated(items, last?.id, all.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const first = await port.mentions("work", { since, limit: 1 })
    assert.deepEqual(first.messages.map((message) => message.id), [3])
    assert.ok(first.next !== undefined)
    const secondCall = await port.mentions("work", { since, limit: 1, offset: first.next })
    assert.deepEqual(secondCall.messages.map((message) => message.id), [2])
    assert.ok(secondCall.next !== undefined)
    const third = await port.mentions("work", { since, limit: 1, offset: secondCall.next })
    assert.deepEqual(third.messages.map((message) => message.id), [1])
    assert.equal(third.next, undefined)
  })
})

test("adapter mentions keeps two chats with same-second mentions ordered across continuation calls", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const firstPeer = chatPeer({ id: -4000391, title: "First Same Second" })
  const secondPeer = chatPeer({ id: -4000392, title: "Second Same Second" })
  const firstDialog = dialogOf(firstPeer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const secondDialog = dialogOf(secondPeer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const second = new Date("2026-12-16T12:00:00Z")
  const first = [
    messageOfStub({ id: 4, date: second, chat: firstPeer, isMention: true }),
    messageOfStub({ id: 2, date: second, chat: firstPeer, isMention: true }),
  ]
  const secondChat = [
    messageOfStub({ id: 3, date: second, chat: secondPeer, isMention: true }),
    messageOfStub({ id: 1, date: second, chat: secondPeer, isMention: true }),
  ]
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([firstDialog, secondDialog]),
      searchMessages: (params) => {
        const held = params as { readonly chatId: number; readonly limit: number; readonly offset?: number }
        const base = held.chatId === firstPeer["id"] ? first : secondChat
        const found = held.offset === undefined ? -1 : base.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = base.slice(start, start + held.limit)
        const last = items.at(-1)
        return paginated(items, last?.id, base.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const page = await port.mentions("work", { since, limit: 2 })
    assert.deepEqual(page.messages.map((message) => message.id), [4, 2])
    assert.ok(page.next !== undefined)
    const next = await port.mentions("work", { since, limit: 2, offset: page.next })
    assert.deepEqual(next.messages.map((message) => message.id), [3, 1])
    assert.equal(next.next, undefined)
  })
})

test("adapter mentions continues short pages while the page total says more remain", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000377, title: "Short Pages" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = Array.from({ length: 5 }, (_, index) =>
    messageOfStub({
      id: 5 - index,
      date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000),
      chat: peer,
      isMention: true,
    }),
  )
  let pages = 0
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: (params) => {
        const held = params as { readonly offset?: number }
        pages += 1
        const found = held.offset === undefined ? -1 : all.findIndex((message) => message.id === held.offset)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(start, start + 2)
        const last = items.at(-1)
        return paginated(items, last?.id, all.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.mentions("work", { since, limit: 10 })
    assert.deepEqual(answer.messages.map((message) => message.id), [5, 4, 3, 2, 1])
    assert.equal(answer.next, undefined)
  })
  assert.equal(pages, 3)
})

test("adapter mentions answers next for a zero limit and resumes from it", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000378, title: "Zero Limit" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  const all = [
    messageOfStub({ id: 3, date: new Date("2026-12-16T12:00:03Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 2, date: new Date("2026-12-16T12:00:02Z"), chat: peer, isMention: true }),
    messageOfStub({ id: 1, date: new Date("2026-12-16T12:00:01Z"), chat: peer, isMention: true }),
  ]
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: () => paginated(all, undefined, all.length),
    },
  })
  await withPort(stub, async (port) => {
    const zero = await port.mentions("work", { since, limit: 0 })
    assert.deepEqual(zero.messages, [])
    assert.ok(zero.next !== undefined)
    const resumed = await port.mentions("work", { since, limit: 2, offset: zero.next })
    assert.deepEqual(resumed.messages.map((message) => message.id), [3, 2])
    assert.ok(resumed.next !== undefined)
    const zeroAgain = await port.mentions("work", { since, limit: 0, offset: resumed.next })
    assert.deepEqual(zeroAgain.messages, [])
    assert.ok(zeroAgain.next !== undefined)
    const last = await port.mentions("work", { since, limit: 2, offset: zeroAgain.next })
    assert.deepEqual(last.messages.map((message) => message.id), [1])
    assert.equal(last.next, undefined)
  })
})

test("adapter mentions skips chat types that are not truly a group or a supergroup", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const dialogs = ["gigagroup", "monoforum", "community", "mystery"].map((chatType, index) =>
    dialogOf(chatPeer({ id: -4000380 - index, chatType, title: `Other ${index}` }), {
      lastMessage: { date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000) },
    }),
  )
  let searches = 0
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs(dialogs),
      searchMessages: () => {
        searches += 1
        return paginated([])
      },
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual((await port.mentions("work", { since, limit: 10 })).messages, [])
  })
  assert.equal(searches, 0)
})

test("adapter mentions skips a chat Telegram refuses and still searches the rest", async () => {
  const since = at("2026-12-15T00:00:00Z")
  for (const name of [
    "CHANNEL_PRIVATE",
    "CHANNEL_INVALID",
    "CHANNEL_BANNED",
    "CHAT_FORBIDDEN",
    "USER_BANNED_IN_CHANNEL",
    "USER_NOT_PARTICIPANT",
  ]) {
    const refusedPeer = chatPeer({ id: -4000340, title: "Refused" })
    const activePeer = chatPeer({ id: -4000341, title: "Active" })
    const dialogs = [
      dialogOf(refusedPeer, { lastMessage: { date: new Date("2026-12-16T11:00:00Z") } }),
      dialogOf(activePeer, { lastMessage: { date: new Date("2026-12-16T10:00:00Z") } }),
    ]
    const stub = stubClient({
      handlers: {
        iterDialogs: libraryDialogs(dialogs),
        searchMessages: (params) => {
          const chatId = (params as { readonly chatId: number }).chatId
          if (chatId === refusedPeer["id"]) throw rpc(name)
          return paginated([
            messageOfStub({ id: 70, date: new Date("2026-12-16T09:00:00Z"), chat: activePeer, isMention: true }),
          ])
        },
      },
    })
    await withPort(stub, async (port) => {
      const answer = await port.mentions("work", { since, limit: 10 })
      assert.deepEqual(answer.messages.map((message) => message.id), [70], name)
    })
  }
  const refusedPeer = chatPeer({ id: -4000342, title: "Refused" })
  const activePeer = chatPeer({ id: -4000343, title: "Active" })
  const dialogs = [
    dialogOf(refusedPeer, { lastMessage: { date: new Date("2026-12-16T11:00:00Z") } }),
    dialogOf(activePeer, { lastMessage: { date: new Date("2026-12-16T10:00:00Z") } }),
  ]
  const flood = stubClient({
    handlers: {
      iterDialogs: libraryDialogs(dialogs),
      searchMessages: (params) => {
        const chatId = (params as { readonly chatId: number }).chatId
        if (chatId === refusedPeer["id"]) throw rpc("FLOOD_WAIT_%d", 420, { seconds: 5 })
        return paginated([])
      },
    },
  })
  await withPort(flood, async (port) => {
    assertRefusal(await refusalOf(() => port.mentions("work", { since, limit: 10 })), mustWait(5))
  })
})

test("adapter mentions refuses when a chat needs more than five pages", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const peer = chatPeer({ id: -4000350, title: "Endless" })
  const dialog = dialogOf(peer, { lastMessage: { date: new Date("2026-12-16T12:00:00Z") } })
  let searches = 0
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([dialog]),
      searchMessages: () => {
        searches += 1
        const items = Array.from({ length: 100 }, (_, index) =>
          messageOfStub({
            id: 5000 - searches * 100 - index,
            date: new Date("2026-12-16T09:00:00Z"),
            chat: peer,
            isMention: true,
          }),
        )
        return paginated(items, 4000 - searches * 100, 10_000)
      },
    },
  })
  await withPort(stub, async (port) => {
    assertRefusal(await refusalOf(() => port.mentions("work", { since, limit: 500 })), mentionsTooWide())
  })
  assert.equal(searches, 5)
})

test("adapter stored cursors are bound to their alias and operation", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const firstDialog = dialogOf(chatPeer({ id: -4000303 }), {
    lastMessage: { date: new Date("2026-12-16T10:00:00Z") },
  })
  const secondDialog = dialogOf(chatPeer({ id: -4000304 }), {
    lastMessage: { date: new Date("2026-12-16T09:00:00Z") },
  })
  const stub = stubClient({
    handlers: {
      iterDialogs: libraryDialogs([firstDialog, secondDialog]),
      searchMessages: () =>
        paginated([messageOfStub({ id: 8, date: new Date("2026-12-15T12:00:00Z") }), messageOfStub({ id: 7 })]),
    },
  })
  const connections = createConnections({
    sessions: async () => ({ session: SESSION, registration: REGISTRATION }),
    open: () => stub.client,
  })
  try {
    const port = createAdapter(connections)
    const page = await port.search("work", { query: "", chat: "-4000303", limit: 1 })
    const searchNext = page.next
    assert.ok(searchNext !== undefined)
    assertRefusal(
      await refusalOf(() => port.search("personal", { query: "", chat: "-4000303", limit: 1, offset: searchNext })),
      badOffset(),
    )
    assertRefusal(
      await refusalOf(() => port.mentions("work", { since, limit: 1, offset: searchNext })),
      badOffset(),
    )
    const chatsPage = await port.chats("work", { limit: 1 })
    const chatsNext = chatsPage.next
    assert.ok(chatsNext !== undefined)
    assertRefusal(await refusalOf(() => port.chats("personal", { limit: 1, offset: chatsNext })), badOffset())
    assertRefusal(await refusalOf(() => port.search("work", { query: "", limit: 1, offset: chatsNext })), badOffset())
  } finally {
    await connections.dispose()
  }
})

test("adapter thread follows a channel post's discussion message into its discussion group", async () => {
  const comment = messageOfStub({ id: 4, chat: chatPeer({ id: -1000000500000003 }), text: "Comment" })
  const stub = stubClient({
    handlers: {
      getDiscussionMessage: () => ({
        id: 99,
        chat: chatPeer({ id: -1000000500000003 }),
        replyToMessage: null,
        replies: null,
        sender: userPeer(),
        text: "",
        date: new Date(),
        editDate: null,
        isOutgoing: false,
        isMention: false,
        media: null,
      }),
      searchMessages: (params) => {
        assert.equal((params as { readonly chatId?: unknown }).chatId, -1000000500000003)
        assert.equal((params as { readonly threadId?: unknown }).threadId, 99)
        return paginated([comment])
      },
    },
  })
  await withPort(stub, async (port) => {
    const replies = await port.thread("work", { chat: "-1000000600000001", rootId: 1, limit: 10 })
    assert.deepEqual(replies.map((reply) => ({ id: reply.id, chatId: reply.chatId })), [
      { id: 4, chatId: "-1000000500000003" },
    ])
  })
})

test("adapter folders and folderChats follow the account's folders and remove the default", async () => {
  const filter = {
    _: "dialogFilter",
    id: 1,
    title: { text: "Projects", entities: [] },
    pinnedPeers: [],
    includePeers: [],
    excludePeers: [],
  }
  const chatlist = {
    _: "dialogFilterChatlist",
    id: 2,
    title: { text: "Imported", entities: [] },
    pinnedPeers: [],
    includePeers: [],
  }
  const defaultFilter = { _: "dialogFilterDefault" }
  const dialogs = [dialogOf(userPeer({ id: 2000101 }), { lastMessage: { date: new Date("2026-12-16T09:00:00Z") } })]
  const stub = stubClient({
    handlers: {
      getFolders: () => ({ filters: [defaultFilter, filter, chatlist] }),
      iterDialogs: (params) => {
        const folder = (params as { readonly folder?: unknown }).folder
        return asyncIterableOf(folder === 2 ? [] : dialogs)
      },
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual(await port.folders("work"), [
      { id: 1, title: "Projects" },
      { id: 2, title: "Imported" },
    ])
    const chats = await port.folderChats("work", { folder: 1 })
    assert.equal(chats?.length, 1)
    assert.equal(chats?.[0]?.id, "2000101")
    const call = stub.callsOf("iterDialogs")[0]?.args[0] as { readonly folder?: unknown }
    assert.equal(call.folder, filter)
    assert.deepEqual(await port.folderChats("work", { folder: 2 }), [])
    const secondCall = stub.callsOf("iterDialogs")[1]?.args[0] as { readonly folder?: unknown }
    assert.equal(secondCall.folder, 2)
    assert.equal(await port.folderChats("work", { folder: 99 }), undefined)
    assert.equal(stub.callsOf("iterDialogs").length, 2)
  })
})

test("adapter watch turns onNewMessage into content-free notes until stopped and survives listener errors", async () => {
  const stub = stubClient()
  await withPort(stub, async (port) => {
    const notes: TelegramNote[] = []
    const stop = await port.watch("work", (note) => {
      notes.push(note)
      throw new Error("listener failure")
    })
    assert.equal(stub.listeners(), 1)
    stub.emit(
      messageOfStub({
        chat: chatPeer({ id: -4000303 }),
        sender: userPeer({ id: 2000101 }),
        isMention: true,
        text: "secret text must not be in the note",
      }),
    )
    assert.deepEqual(notes, [{ chatId: "-4000303", fromId: "2000101", mentioned: true }])
    assert.equal(JSON.stringify(notes).includes("secret text"), false)
    stop()
    stop()
    assert.equal(stub.listeners(), 0)
  })
})

test("adapter send and sendFiles send once with plain text, documents and the abort signal", async () => {
  const controller = new AbortController()
  const medias: unknown[] = []
  const uploads: Array<{ readonly params: unknown; readonly uploaded: unknown }> = []
  const stub = stubClient({
    handlers: {
      sendText: (peer, text, params) => {
        assert.equal(peer, -4000303)
        assert.equal(text, "Hello")
        assert.deepEqual(params, { replyTo: 4, threadId: 2, abortSignal: controller.signal })
        return { id: 9, date: new Date("2026-12-16T10:00:00Z") }
      },
      uploadFile: (params) => {
        const held = params as { readonly file?: Uint8Array; readonly fileName?: string }
        const uploaded = {
          inputFile: { _: "inputFile", id: uploads.length + 1, parts: 1, name: held.fileName ?? "", md5Checksum: "" },
          size: held.file?.length ?? 0,
          mime: "text/plain",
        }
        uploads.push({ params, uploaded })
        return uploaded
      },
      sendMediaGroup: (peer, list, params) => {
        assert.equal(peer, -4000303)
        const held = params as { readonly abortSignal?: AbortSignal }
        assert.equal(held.abortSignal, controller.signal)
        medias.push(...(list as unknown[]))
        return [
          { id: 20, date: new Date("2026-12-16T10:00:00Z") },
          { id: 21, date: new Date("2026-12-16T10:00:00Z") },
        ]
      },
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual(
      await port.send(
        "work",
        { chat: "-4000303", text: "Hello", replyToId: 4, topicId: 2 },
        controller.signal,
      ),
      { id: 9, date: at("2026-12-16T10:00:00Z") },
    )
    const one = new Uint8Array([1, 2])
    const two = new Uint8Array([3])
    assert.deepEqual(
      await port.sendFiles(
        "work",
        {
          chat: "-4000303",
          caption: "Files",
          files: [
            { name: "one.txt", bytes: one },
            { name: "two.txt", bytes: two },
          ],
        },
        controller.signal,
      ),
      { ids: [20, 21], date: at("2026-12-16T10:00:00Z") },
    )
    assert.equal(medias.length, 2)
    assert.equal(uploads.length, 2)
    const firstUpload = uploads[0]?.params as { readonly file?: Uint8Array; readonly fileName?: string; readonly abortSignal?: AbortSignal }
    const secondUpload = uploads[1]?.params as { readonly file?: Uint8Array; readonly fileName?: string; readonly abortSignal?: AbortSignal }
    assert.deepEqual(firstUpload.file, one)
    assert.equal(firstUpload.fileName, "one.txt")
    assert.deepEqual(secondUpload.file, two)
    assert.equal(secondUpload.fileName, "two.txt")
    assert.ok(firstUpload.abortSignal instanceof AbortSignal)
    assert.ok(secondUpload.abortSignal instanceof AbortSignal)
    assert.equal(firstUpload.abortSignal.aborted, false)
    assert.deepEqual(medias[0], {
      type: "document",
      file: uploads[0]?.uploaded,
      fileName: "one.txt",
      caption: "Files",
    })
    assert.deepEqual(medias[1], {
      type: "document",
      file: uploads[1]?.uploaded,
      fileName: "two.txt",
    })
  })

  const write = stubClient({
    handlers: {
      sendText: () => {
        throw rpc("CHAT_WRITE_FORBIDDEN")
      },
      sendMedia: () => {
        throw rpc("CHAT_SEND_DOCS_FORBIDDEN")
      },
      sendMediaGroup: () => {
        throw rpc("CHAT_SEND_DOCS_FORBIDDEN")
      },
    },
  })
  await withPort(write, async (port) => {
    assertRefusal(await refusalOf(() => port.send("work", { chat: "-4000303", text: "x" })), cannotWrite("-4000303"))
    assertRefusal(
      await refusalOf(() =>
        port.sendFiles("work", { chat: "-4000303", caption: "x", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] }),
      ),
      cannotSendFiles("-4000303"),
    )
  })

  const bad = stubClient({
    handlers: {
      sendMedia: () => {
        throw rpc("MEDIA_INVALID")
      },
      sendMediaGroup: () => {
        throw rpc("MEDIA_INVALID")
      },
    },
  })
  await withPort(bad, async (port) => {
    assertRefusal(
      await refusalOf(() =>
        port.sendFiles("work", { chat: "-4000303", caption: "x", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] }),
      ),
      badFiles("-4000303"),
    )
  })
})

test("adapter sendFiles passes a local file's bytes with the port's name, never the bare path string", async () => {
  const localPath = "/tmp/local-notes.txt"
  const bytes = new TextEncoder().encode("local notes")
  let uploadParams: { readonly file?: unknown; readonly fileName?: unknown; readonly abortSignal?: AbortSignal } | undefined
  const uploaded = { inputFile: { _: "inputFile", id: 40, parts: 1, name: "local-notes.txt", md5Checksum: "" }, size: bytes.length, mime: "text/plain" }
  let received: { readonly type?: unknown; readonly file?: unknown; readonly fileName?: unknown; readonly caption?: unknown } | undefined
  const stub = stubClient({
    handlers: {
      uploadFile: (params) => {
        uploadParams = params as typeof uploadParams
        return uploaded
      },
      sendMedia: (_peer, media) => {
        received = media as { readonly type?: unknown; readonly file?: unknown; readonly fileName?: unknown; readonly caption?: unknown }
        return { id: 40, date: new Date("2026-12-16T10:00:00Z") }
      },
    },
  })
  await withPort(stub, async (port) => {
    const sent = await port.sendFiles("work", {
      chat: "-4000303",
      caption: "Notes",
      files: [{ name: "local-notes.txt", bytes }],
    })
    assert.deepEqual(sent, { ids: [40], date: at("2026-12-16T10:00:00Z") })
  })
  assert.ok(uploadParams !== undefined)
  assert.ok(uploadParams.file instanceof Uint8Array)
  assert.deepEqual([...(uploadParams.file as Uint8Array)], [...bytes])
  assert.equal(uploadParams.fileName, "local-notes.txt")
  assert.notEqual(uploadParams.file, localPath)
  assert.ok(uploadParams.abortSignal instanceof AbortSignal)
  assert.ok(received !== undefined)
  assert.equal(received.type, "document")
  assert.equal(received.fileName, "local-notes.txt")
  assert.equal(received.file, uploaded)
  assert.notEqual(received.file, localPath)
  assert.notEqual(received.file, "local-notes.txt")
  assert.equal(received.caption, "Notes")
})

test("adapter edit, remove, markRead, saveDraft and react call once and map refusals", async () => {
  const stub = stubClient({
    handlers: {
      editMessage: (params) => {
        assert.deepEqual(params, { chatId: -4000303, message: 4, text: "Edited" })
        return { editDate: new Date("2026-12-16T10:00:00Z"), date: new Date("2026-12-15T10:00:00Z") }
      },
      sendReaction: (params) => {
        const held = params as { readonly emoji?: unknown; readonly message?: unknown; readonly chatId?: unknown }
        if (held.emoji === "👍") throw rpc("MESSAGE_NOT_MODIFIED")
        return null
      },
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual(await port.edit("work", { chat: "-4000303", id: 4, text: "Edited" }), {
      date: at("2026-12-16T10:00:00Z"),
    })
    await port.remove("work", { chat: "-4000303", id: 4 })
    assert.deepEqual(stub.callsOf("deleteMessagesById")[0]?.args, [-4000303, [4], { revoke: true }])
    await port.markRead("work", { chat: "-4000303", maxId: 6 })
    assert.deepEqual(stub.callsOf("readHistory")[0]?.args, [-4000303, { maxId: 6 }])
    await port.saveDraft("work", { chat: "-4000303", text: "Draft" })
    assert.deepEqual(stub.callsOf("saveDraft")[0]?.args, [-4000303, { message: "Draft" }])
    await port.react("work", { chat: "-4000303", id: 4, emoji: "👍" })
    assert.deepEqual(stub.callsOf("sendReaction")[0]?.args[0], {
      chatId: -4000303,
      message: 4,
      emoji: "👍",
    })
    await port.react("work", { chat: "-4000303", id: 4 })
    assert.deepEqual(stub.callsOf("sendReaction")[1]?.args[0], {
      chatId: -4000303,
      message: 4,
      emoji: null,
    })
  })

  const failures = stubClient({
    handlers: {
      editMessage: () => {
        throw rpc("MESSAGE_AUTHOR_REQUIRED")
      },
      deleteMessagesById: () => {
        throw rpc("MESSAGE_DELETE_FORBIDDEN")
      },
      readHistory: () => {
        throw rpc("PEER_ID_INVALID")
      },
      saveDraft: () => {
        throw rpc("CHAT_WRITE_FORBIDDEN")
      },
      sendReaction: () => {
        throw rpc("REACTION_INVALID")
      },
    },
  })
  await withPort(failures, async (port) => {
    assertRefusal(await refusalOf(() => port.edit("work", { chat: "-4000303", id: 4, text: "x" })), cannotChange("-4000303", 4))
    assertRefusal(await refusalOf(() => port.remove("work", { chat: "-4000303", id: 4 })), cannotChange("-4000303", 4))
    assertRefusal(await refusalOf(() => port.markRead("work", { chat: "-4000303", maxId: 6 })), noChat("-4000303"))
    assertRefusal(await refusalOf(() => port.saveDraft("work", { chat: "-4000303", text: "x" })), cannotWrite("-4000303"))
    assertRefusal(
      await refusalOf(() => port.react("work", { chat: "-4000303", id: 4, emoji: "x" })),
      badReaction("x", "-4000303"),
    )
  })
})

test("adapter schedule, scheduled, cancelScheduled, createPoll, poll and invite map their answers and refusals", async () => {
  const scheduledMessages = [
    messageOfStub({ id: 2, date: new Date("2026-12-18T10:00:00Z"), isOutgoing: true, text: "Later" }),
    messageOfStub({ id: 1, date: new Date("2026-12-17T10:00:00Z"), isOutgoing: true, text: "Soon", media: documentMedia() }),
  ]
  const media = { type: "poll" }
  const poll = pollPayload()
  const when = at("2026-12-20T10:00:00Z")
  const stub = stubClient({
    handlers: {
      sendText: (peer, text, params) => {
        assert.equal(peer, -4000303)
        assert.equal(text, "Scheduled")
        assert.deepEqual(params, { schedule: when * 1000 })
        return { id: 31, date: new Date(when * 1000) }
      },
      getAllScheduledMessages: () => scheduledMessages,
      sendMedia: (peer, content, params) => {
        assert.equal(peer, -4000303)
        assert.deepEqual(content, {
          type: "poll",
          question: "Which day?",
          answers: ["Monday", "Tuesday"],
          public: false,
          multiple: true,
        })
        assert.deepEqual(params, {})
        return { id: 12, date: new Date("2026-12-16T10:00:00Z") }
      },
      getMessages: () => [messageOfStub({ id: 12, media })],
      getPollResults: () => poll,
      addChatMembers: () => [],
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual(await port.schedule("work", { chat: "-4000303", text: "Scheduled", sendAt: when }), {
      id: 31,
      sendAt: when,
    })
    const queue = await port.scheduled("work", { chat: "-4000303" })
    assert.deepEqual(queue.map((entry) => ({ id: entry.id, sendAt: entry.sendAt, files: entry.files.length })), [
      { id: 1, sendAt: at("2026-12-17T10:00:00Z"), files: 1 },
      { id: 2, sendAt: at("2026-12-18T10:00:00Z"), files: 0 },
    ])
    await port.cancelScheduled("work", { chat: "-4000303", id: 1 })
    assert.deepEqual(stub.callsOf("deleteScheduledMessages")[0]?.args, [-4000303, [1]])
    assert.deepEqual(
      await port.createPoll("work", {
        chat: "-4000303",
        question: "Which day?",
        options: ["Monday", "Tuesday"],
        multiple: true,
        anonymous: true,
      }),
      { id: 12, date: at("2026-12-16T10:00:00Z") },
    )
    assert.deepEqual(await port.poll("work", { chat: "-4000303", id: 12 }), {
      question: "Which day?",
      options: [
        { text: "Monday", voters: 2 },
        { text: "Tuesday", voters: 1 },
      ],
      totalVoters: 3,
      closed: false,
      multiple: true,
      anonymous: true,
      quiz: false,
    })
    await port.invite("work", { chat: "-4000303", user: "2000101" })
    assert.deepEqual(stub.callsOf("addChatMembers")[0]?.args, [-4000303, 2000101, { forwardCount: 0 }])
  })

  const missing = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ media: null })],
    },
  })
  await withPort(missing, async (port) => {
    assert.equal(await port.poll("work", { chat: "-4000303", id: 12 }), undefined)
    assert.equal(missing.callsOf("getPollResults").length, 0)
  })

  const failures = stubClient({
    handlers: {
      sendText: () => {
        throw rpc("SCHEDULE_DATE_TOO_LATE")
      },
      deleteScheduledMessages: () => {
        throw rpc("MESSAGE_ID_INVALID")
      },
      sendMedia: () => {
        throw rpc("POLL_QUESTION_INVALID")
      },
      addChatMembers: () => [{ userId: 2000101 }],
      getMessages: () => [messageOfStub({ media })],
      getPollResults: () => {
        throw rpc("MESSAGE_ID_INVALID")
      },
    },
  })
  await withPort(failures, async (port) => {
    assertRefusal(
      await refusalOf(() => port.schedule("work", { chat: "-4000303", text: "x", sendAt: when })),
      badScheduleTime("-4000303"),
    )
    assertRefusal(
      await refusalOf(() => port.cancelScheduled("work", { chat: "-4000303", id: 1 })),
      noScheduled("-4000303", 1),
    )
    assertRefusal(
      await refusalOf(() =>
        port.createPoll("work", {
          chat: "-4000303",
          question: "Q",
          options: ["A", "B"],
          multiple: false,
          anonymous: true,
        }),
      ),
      badPoll("-4000303"),
    )
    assertRefusal(
      await refusalOf(() => port.invite("work", { chat: "-4000303", user: "2000101" })),
      cannotBeInvited("2000101", "-4000303"),
    )
    assert.equal(await port.poll("work", { chat: "-4000303", id: 12 }), undefined)
  })

  const moreFailures = stubClient({
    handlers: {
      sendText: () => {
        throw rpc("SCHEDULE_TOO_MUCH")
      },
      deleteScheduledMessages: () => {
        throw rpc("MESSAGE_DELETE_FORBIDDEN")
      },
      sendMedia: () => {
        throw rpc("CHAT_SEND_POLL_FORBIDDEN")
      },
      addChatMembers: () => {
        throw rpc("USER_PRIVACY_RESTRICTED")
      },
    },
  })
  await withPort(moreFailures, async (port) => {
    assertRefusal(
      await refusalOf(() => port.schedule("work", { chat: "-4000303", text: "x", sendAt: when })),
      scheduleFull("-4000303"),
    )
    assertRefusal(
      await refusalOf(() => port.cancelScheduled("work", { chat: "-4000303", id: 1 })),
      cannotCancel("-4000303", 1),
    )
    assertRefusal(
      await refusalOf(() =>
        port.createPoll("work", {
          chat: "-4000303",
          question: "Q",
          options: ["A", "B"],
          multiple: false,
          anonymous: true,
        }),
      ),
      cannotPoll("-4000303"),
    )
    assertRefusal(
      await refusalOf(() => port.invite("work", { chat: "-4000303", user: "2000101" })),
      cannotBeInvited("2000101", "-4000303"),
    )
  })

  const inviteFailures = stubClient({
    handlers: {
      addChatMembers: () => {
        throw rpc("USER_ALREADY_PARTICIPANT")
      },
    },
  })
  await withPort(inviteFailures, async (port) => {
    assertRefusal(
      await refusalOf(() => port.invite("work", { chat: "-4000303", user: "2000101" })),
      alreadyMember("2000101", "-4000303"),
    )
  })

  const adminFailures = stubClient({
    handlers: {
      addChatMembers: () => {
        throw rpc("CHAT_ADMIN_REQUIRED")
      },
    },
  })
  await withPort(adminFailures, async (port) => {
    assertRefusal(
      await refusalOf(() => port.invite("work", { chat: "-4000303", user: "2000101" })),
      cannotInvite("-4000303"),
    )
    assertRefusal(
      await refusalOf(() => port.invite("work", { chat: "-4000303", user: "not-a-user" })),
      noUser("not-a-user"),
    )
  })
})

test("a 406 poll restriction stays a cannot-poll refusal and keeps the session client", async () => {
  let ended = 0
  let opens = 0
  const stub = stubClient({
    handlers: {
      sendMedia: () => {
        throw new tl.RpcError(406, "POLL_MEMBER_RESTRICTED")
      },
    },
  })
  const connections = createConnections({
    sessions: async () => ({ session: SESSION, registration: REGISTRATION }),
    ended: () => {
      ended += 1
    },
    open: () => {
      opens += 1
      return stub.client
    },
  })
  try {
    const port = createAdapter(connections)
    assertRefusal(
      await refusalOf(() =>
        port.createPoll("work", { chat: "-4000303", question: "Q", options: ["A", "B"], multiple: false, anonymous: true }),
      ),
      cannotPoll("-4000303"),
    )
    assert.equal(ended, 0)
    assert.equal(stub.callsOf("destroy").length, 0)
    assert.equal((await port.user("work")).id, "1000001")
    assert.equal(opens, 1)
  } finally {
    await connections.dispose()
  }
})

test("download passes a library-valid limit, uses no limit for a known size, and refuses over-cap files", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const checkLimit = (params: unknown): { readonly limit?: number; readonly fileSize?: number } => {
    const held = params as { readonly limit?: number; readonly fileSize?: number }
    if (held.limit !== undefined && held.limit !== held.fileSize) {
      if (held.limit % 4096 !== 0) throw new MtArgumentError(`Invalid limit: ${held.limit}`)
      if (1048576 % held.limit !== 0) throw new MtArgumentError(`Invalid limit: ${held.limit}`)
    }
    return held
  }

  let knownParams: { readonly limit?: number; readonly fileSize?: number } | undefined
  const known = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ id: 1, media: documentMedia({ fileSize: 4 }) })],
      downloadAsBuffer: (_location, params) => {
        knownParams = checkLimit(params)
        return bytes
      },
    },
  })
  await withPort(known, async (port) => {
    assert.deepEqual([...(await port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 4 }))], [1, 2, 3, 4])
  })
  assert.equal(knownParams?.limit, undefined)
  assert.equal(knownParams?.fileSize, 4)

  const knownOver = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ id: 1, media: documentMedia({ fileSize: 5 }) })],
    },
  })
  await withPort(knownOver, async (port) => {
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 4 })),
      fileTooLarge(4),
    )
    assert.equal(knownOver.callsOf("downloadAsBuffer").length, 0)
  })

  let unknownParams: { readonly limit?: number; readonly fileSize?: number } | undefined
  const unknown = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ id: 1, media: documentMedia({ fileSize: undefined }) })],
      downloadAsBuffer: (_location, params) => {
        unknownParams = checkLimit(params)
        return new Uint8Array(3)
      },
    },
  })
  await withPort(unknown, async (port) => {
    assert.deepEqual([...(await port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 10 }))], [0, 0, 0])
  })
  assert.ok((unknownParams?.limit ?? 0) > 10)
  assert.equal((unknownParams?.limit ?? 1) % 4096, 0)

  const unknownOver = stubClient({
    handlers: {
      getMessages: () => [messageOfStub({ id: 1, media: documentMedia({ fileSize: undefined }) })],
      downloadAsBuffer: (_location, params) => {
        checkLimit(params)
        return new Uint8Array(11)
      },
    },
  })
  await withPort(unknownOver, async (port) => {
    assertRefusal(
      await refusalOf(() => port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 10 })),
      fileTooLarge(10),
    )
  })
})

test("each file upload gets its own FILE_DEADLINE_MS budget and the send call is not deadline-bounded", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const uploadSignals: AbortSignal[] = []
    const uploadParams: unknown[] = []
    let sendSignal: AbortSignal | undefined
    let finishSend: (() => void) | undefined
    const uploaded = (name: string) => ({
      inputFile: { _: "inputFile", id: 1, parts: 1, name, md5Checksum: "" },
      size: 1,
      mime: "application/octet-stream",
    })
    const stub = stubClient({
      handlers: {
        uploadFile: (params) => {
          uploadParams.push(params)
          const held = params as { readonly abortSignal?: AbortSignal; readonly fileName?: string }
          if (held.abortSignal !== undefined) uploadSignals.push(held.abortSignal)
          return new Promise((resolve) => {
            setTimeout(() => resolve(uploaded(held.fileName ?? "")), 100_000)
          })
        },
        sendMediaGroup: (_peer, _medias, params) => {
          sendSignal = (params as { readonly abortSignal?: AbortSignal }).abortSignal
          return new Promise((resolve) => {
            finishSend = () =>
              resolve([
                { id: 20, date: new Date("2026-12-16T10:00:00Z") },
                { id: 21, date: new Date("2026-12-16T10:00:00Z") },
              ])
          })
        },
      },
    })
    const controller = new AbortController()
    await withPort(stub, async (port) => {
      const pending = port.sendFiles(
        "work",
        {
          chat: "-4000303",
          caption: "Files",
          files: [
            { name: "a.txt", bytes: new Uint8Array([1]) },
            { name: "b.txt", bytes: new Uint8Array([2]) },
          ],
        },
        controller.signal,
      )
      for (let turn = 0; turn < 50 && uploadParams.length < 1; turn += 1) await Promise.resolve()
      assert.equal(uploadParams.length, 1)
      assert.equal(uploadSignals.length, 1)
      mock.timers.tick(100_000)
      for (let turn = 0; turn < 50 && uploadParams.length < 2; turn += 1) await Promise.resolve()
      assert.equal(uploadParams.length, 2)
      assert.equal(uploadSignals.length, 2)
      mock.timers.tick(100_000)
      for (let turn = 0; turn < 50 && sendSignal === undefined; turn += 1) await Promise.resolve()
      assert.equal(sendSignal, controller.signal)
      assert.equal(uploadSignals[0]?.aborted, false)
      assert.equal(uploadSignals[1]?.aborted, false)
      assert.notEqual(uploadSignals[0], uploadSignals[1])
      assert.equal((uploadParams[0] as { readonly fileName?: string }).fileName, "a.txt")
      assert.equal((uploadParams[1] as { readonly fileName?: string }).fileName, "b.txt")
      mock.timers.tick(FILE_DEADLINE_MS)
      let settled = false
      void pending.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        },
      )
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
      assert.equal(settled, false)
      assert.equal(sendSignal?.aborted, false)
      assert.ok(finishSend !== undefined)
      finishSend()
      assert.deepEqual(await pending, { ids: [20, 21], date: at("2026-12-16T10:00:00Z") })
    })
  } finally {
    mock.timers.reset()
  }
})

test("a caller abort during the send call answers the redacted uncertain outcome", async () => {
  const controller = new AbortController()
  let sendSignal: AbortSignal | undefined
  const stub = stubClient({
    handlers: {
      sendMediaGroup: (_peer, _medias, params) => {
        sendSignal = (params as { readonly abortSignal?: AbortSignal }).abortSignal
        const signal = sendSignal
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        })
      },
    },
  })
  await withPort(stub, async (port) => {
    const pending = port.sendFiles(
      "work",
      {
        chat: "-4000303",
        caption: "x",
        files: [
          { name: "a.txt", bytes: new Uint8Array([1]) },
          { name: "b.txt", bytes: new Uint8Array([2]) },
        ],
      },
      controller.signal,
    )
    for (let turn = 0; turn < 50 && sendSignal === undefined; turn += 1) await Promise.resolve()
    assert.equal(sendSignal, controller.signal)
    controller.abort()
    const error = await refusalOf(() => pending)
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "Telegram did not confirm the change, so its outcome is uncertain")
    assert.equal(error.next, "Check the chat in Telegram before planning another attempt. The plugin made one attempt and will not retry it.")
  })
})

test("every RPC call clamps per-call retry and flood-sleep parameters to one attempt", async () => {
  const stack = requestMiddlewares()
  let seen: Record<string, unknown> | undefined
  const first = stack[0]
  assert.ok(first !== undefined)
  await first(
    {
      request: { _: "upload.getFile", location: {}, offset: 0, limit: 4096 } as never,
      manager: {} as never,
      params: { maxRetryCount: Infinity, floodSleepThreshold: Infinity },
    },
    async (ctx) => {
      seen = ctx.params as Record<string, unknown>
      return "ok"
    },
  )
  assert.equal(seen?.["maxRetryCount"], 0)
  assert.equal(seen?.["floodSleepThreshold"], 0)

  let calls = 0
  const floodError = { _: "mt_rpc_error", errorCode: 420, errorMessage: "FLOOD_WAIT_30" }
  type MidCtx = Parameters<(typeof stack)[number]>[0]
  let run = async (_ctx: MidCtx): Promise<unknown> => {
    calls += 1
    return floodError
  }
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const middleware = stack[index]
    if (middleware === undefined) continue
    const next = run
    run = (ctx) => middleware(ctx, next)
  }
  const result = await run({
    request: { _: "messages.sendMessage", peer: {}, message: "x", randomId: {} } as never,
    manager: {
      teardownSignal: new AbortController().signal,
      _log: { warn: () => undefined, debug: () => undefined, info: () => undefined },
      params: { isPremium: false },
    } as never,
    params: { maxRetryCount: Infinity, floodSleepThreshold: Infinity },
  })
  assert.deepEqual(result, floodError)
  assert.equal(calls, 1, "a flood wait is answered after one attempt, without sleeping or retrying")
})

test("download calls abort at FILE_DEADLINE_MS and answer the reached refusal", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    let downloadSignal: AbortSignal | undefined
    const downloadStub = stubClient({
      handlers: {
        getMessages: () => [messageOfStub({ id: 1, media: documentMedia({ fileSize: 4 }) })],
        downloadAsBuffer: (_location, params) => {
          const signal = (params as { readonly abortSignal?: AbortSignal }).abortSignal
          downloadSignal = signal
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
          })
        },
      },
    })
    await withPort(downloadStub, async (port) => {
      const pending = port.download("work", { chat: "-4000303", id: 1, index: 0, maxBytes: 10 })
      for (let turn = 0; turn < 50 && downloadSignal === undefined; turn += 1) await Promise.resolve()
      assert.ok(downloadSignal !== undefined)
      mock.timers.tick(FILE_DEADLINE_MS)
      const error = await refusalOf(() => pending)
      assert.equal(error.code, "UNAVAILABLE")
      assert.equal(error.what, "Telegram could not be reached")
      assert.equal(downloadSignal.aborted, true)
    })
  } finally {
    mock.timers.reset()
  }
})

test("history fetches a fixed page of 100 so limit 1 with fromId finds the 150th newest message", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const all = Array.from({ length: 150 }, (_, index) =>
    messageOfStub({
      id: 150 - index,
      date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 1000),
      sender: userPeer({ id: index === 149 ? 2000101 : 2000102 }),
    }),
  )
  const limits: number[] = []
  const stub = stubClient({
    handlers: {
      getHistory: (_peer, params) => {
        const held = params as { readonly limit?: number; readonly offset?: { readonly id?: number } }
        limits.push(held.limit ?? 0)
        const offsetId = held.offset?.id
        const found = offsetId === undefined ? -1 : all.findIndex((message) => (message as { readonly id?: number }).id === offsetId)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(start, start + (held.limit ?? 100))
        const last = items.at(-1) as { readonly id?: number } | undefined
        return paginated(items, last?.id === undefined ? undefined : { id: last.id, date: 0 }, all.length)
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.history("work", { chat: "-4000303", limit: 1, since, fromId: "2000101" })
    assert.deepEqual(answer.map((message) => message.id), [1])
  })
  assert.deepEqual(limits, [100, 100])
})

test("history answers a short fifth page without refusing the read as too wide", async () => {
  const since = at("2026-12-15T00:00:00Z")
  const fullPages = Array.from({ length: 4 }, (_, page) =>
    Array.from({ length: 100 }, (_, index) =>
      messageOfStub({
        id: 10_000 - page * 100 - index,
        date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - (page * 100 + index) * 1000),
        sender: userPeer({ id: 2000102 }),
      }),
    ),
  )
  const shortPage = Array.from({ length: 3 }, (_, index) =>
    messageOfStub({
      id: 30 - index,
      date: new Date(Date.UTC(2026, 11, 16, 10, 0, 0) - index * 1000),
      sender: userPeer({ id: 2000101 }),
    }),
  )
  const pages = [...fullPages, shortPage]
  const totalCount = pages.reduce((sum, page) => sum + page.length, 0)
  let pageIndex = 0
  const stub = stubClient({
    handlers: {
      getHistory: () => {
        const items = pages[pageIndex] ?? []
        pageIndex += 1
        const last = items.at(-1) as { readonly id?: number } | undefined
        return paginated(items, last?.id === undefined ? undefined : { id: last.id, date: 0 }, totalCount)
      },
    },
  })
  await withPort(stub, async (port) => {
    const answer = await port.history("work", { chat: "-4000303", limit: 20, since, fromId: "2000101" })
    assert.deepEqual(answer.map((message) => message.id), [30, 29, 28])
  })
})

test("history starts at until, stops at since, and refuses rather than cutting a wide read short", async () => {
  const old = Array.from({ length: 20 }, (_, index) =>
    messageOfStub({ id: 100 - index, date: new Date("2026-12-14T00:00:00Z") }),
  )
  let sinceCalls = 0
  const sinceStub = stubClient({
    handlers: {
      getHistory: () => {
        sinceCalls += 1
        return paginated(old, { id: 50 - sinceCalls, date: 0 }, old.length)
      },
    },
  })
  await withPort(sinceStub, async (port) => {
    assert.deepEqual(
      await port.history("work", { chat: "-4000303", limit: 20, since: at("2026-12-15T00:00:00Z") }),
      [],
    )
  })
  assert.ok(sinceCalls <= 2)

  const until = at("2026-11-15T23:59:59Z")
  const since = at("2026-11-01T00:00:00Z")
  let firstOffset: unknown
  const untilStub = stubClient({
    handlers: {
      getHistory: (_peer, params) => {
        const offset = (params as { readonly offset?: { readonly id: number; readonly date: number } }).offset
        if (firstOffset === undefined) firstOffset = offset
        if (offset?.id === 0 && offset.date === until + 1) {
          return paginated(
            [
              messageOfStub({ id: 500, date: new Date(until * 1000) }),
              messageOfStub({ id: 499, date: new Date((until - 86_400) * 1000) }),
            ],
            undefined,
            2,
          )
        }
        const busy = Array.from({ length: 20 }, (_, index) =>
          messageOfStub({
            id: 1000 - index,
            date: new Date(Date.UTC(2026, 11, 16, 12, 0, 0) - index * 86_400_000),
          }),
        )
        return paginated(busy, { id: 900, date: 0 }, busy.length)
      },
    },
  })
  await withPort(untilStub, async (port) => {
    const answer = await port.history("work", { chat: "-4000303", limit: 5, since, until })
    assert.deepEqual(answer.map((message) => message.id), [500, 499])
  })
  assert.deepEqual(firstOffset, { id: 0, date: until + 1 })

  const other = Array.from({ length: 100 }, (_, index) =>
    messageOfStub({
      id: 100 - index,
      date: new Date("2026-12-15T12:00:00Z"),
      sender: userPeer({ id: 2000101 }),
    }),
  )
  let historyCalls = 0
  const capStub = stubClient({
    handlers: {
      getHistory: () => {
        historyCalls += 1
        return paginated(other, { id: 500 - historyCalls, date: 0 }, 500)
      },
    },
  })
  await withPort(capStub, async (port) => {
    assertRefusal(
      await refusalOf(() => port.history("work", { chat: "-4000303", limit: 20, fromId: "9999999" })),
      historyTooWide("-4000303"),
    )
  })
  assert.equal(historyCalls, 5)

  const all = Array.from({ length: 100 }, (_, index) =>
    messageOfStub({
      id: 1000 - index,
      date: new Date(Date.UTC(2026, 11, 15, 12, 0, 0) - index * 1000),
      isMention: true,
    }),
  )
  let searchCalls = 0
  const searchStub = stubClient({
    handlers: {
      searchMessages: (params) => {
        searchCalls += 1
        const offset = (params as { readonly offset?: number }).offset
        const found = offset === undefined ? -1 : all.findIndex((message) => message.id === offset)
        const start = found === -1 ? 0 : found + 1
        const items = all.slice(Math.max(0, start), Math.max(0, start) + 6)
        const last = items.at(-1)
        return paginated(items, last?.id, all.length)
      },
    },
  })
  await withPort(searchStub, async (port) => {
    const first = await port.search("work", { query: "", chat: "-4000303", limit: 5 })
    assert.deepEqual(first.messages.map((message) => message.id), [1000, 999, 998, 997, 996])
    const searchNext = first.next
    assert.ok(searchNext !== undefined)
    const second = await port.search("work", { query: "", chat: "-4000303", limit: 5, offset: searchNext })
    assert.deepEqual(second.messages.map((message) => message.id), [995, 994, 993, 992, 991])
  })
  assert.ok(searchCalls <= 10)

  let searchCapCalls = 0
  const searchCapStub = stubClient({
    handlers: {
      searchMessages: () => {
        searchCapCalls += 1
        const items = all.slice(0, 6)
        return paginated(items, 5000 + searchCapCalls, all.length)
      },
    },
  })
  await withPort(searchCapStub, async (port) => {
    const answer = await port.search("work", {
      query: "",
      chat: "-4000303",
      limit: 20,
      fromId: "9999999",
    })
    assert.deepEqual(answer.messages, [])
    assert.equal(typeof answer.next, "string")
  })
  assert.equal(searchCapCalls, 5)
})

test("thread lets a flood wait through as RATE_LIMITED without a second call", async () => {
  const stub = stubClient({
    handlers: {
      getDiscussionMessage: () => {
        throw rpc("FLOOD_WAIT_%d", 420, { seconds: 5 })
      },
    },
  })
  await withPort(stub, async (port) => {
    assertRefusal(
      await refusalOf(() => port.thread("work", { chat: "-4000303", rootId: 7, limit: 2 })),
      mustWait(5),
    )
    assert.equal(stub.callsOf("searchMessages").length, 0)
  })
})

test("edit treats MESSAGE_NOT_MODIFIED as success and reads the message back once", async () => {
  const stub = stubClient({
    handlers: {
      editMessage: () => {
        throw rpc("MESSAGE_NOT_MODIFIED")
      },
      getMessages: (_peer, id) => [
        messageOfStub({
          id,
          date: new Date("2026-12-15T10:00:00Z"),
          editDate: new Date("2026-12-16T10:00:00Z"),
          text: "Edited",
        }),
      ],
    },
  })
  await withPort(stub, async (port) => {
    assert.deepEqual(await port.edit("work", { chat: "-4000303", id: 7, text: "Edited" }), {
      date: at("2026-12-16T10:00:00Z"),
    })
  })
  assert.equal(stub.callsOf("getMessages").length, 1)
})

test("a missing peer refills the chat list once per alias and throttles misses for 60 seconds", async () => {
  let listed = 0
  let resolved = false
  let resolutions = 0
  let clock = 0
  const found = stubClient({
    handlers: {
      resolvePeer: (peer) => {
        resolutions += 1
        if (!resolved) throw new MtPeerNotFoundError(`peer ${String(peer)} is not found in local cache`)
        return { _: "inputPeerSelf" }
      },
      iterDialogs: (params) => {
        listed += 1
        assert.equal((params as { readonly limit?: number }).limit, 300)
        resolved = true
        return asyncIterableOf([])
      },
      getMessages: (_peer, id) => [messageOfStub({ id })],
    },
  })
  await withPort(
    found,
    async (port) => {
      const message = await port.message("work", { chat: "2000101", id: 7 })
      assert.equal(message?.id, 7)
    },
    { now: () => clock },
  )
  assert.equal(listed, 1)
  assert.equal(resolutions, 2)

  let wrongListed = 0
  const wrong = stubClient({
    handlers: {
      resolvePeer: () => {
        throw new MtPeerNotFoundError("peer is not found in local cache")
      },
      iterDialogs: () => {
        wrongListed += 1
        return asyncIterableOf([])
      },
    },
  })
  await withPort(
    wrong,
    async (port) => {
      assertRefusal(await refusalOf(() => port.message("work", { chat: "999", id: 1 })), noChat("999"))
      assert.equal(wrongListed, 1)
      assertRefusal(await refusalOf(() => port.message("work", { chat: "998", id: 1 })), noChat("998"))
      assert.equal(wrongListed, 1)
      clock += 60_000
      assertRefusal(await refusalOf(() => port.message("work", { chat: "997", id: 1 })), noChat("997"))
      assert.equal(wrongListed, 2)
    },
    { now: () => clock },
  )
})

test("a failed chat-list refill goes through failureOf, does not stamp the throttle and is shared per alias", async () => {
  let listCalls = 0
  let failList = true
  let resolved = false
  const stub = stubClient({
    handlers: {
      resolvePeer: () => {
        throw new MtPeerNotFoundError("peer is not found in local cache")
      },
      iterDialogs: () => {
        listCalls += 1
        if (failList) {
          return {
            [Symbol.asyncIterator]() {
              return this
            },
            next: () => Promise.reject(new Error("chat list failed")),
          }
        }
        resolved = true
        return asyncIterableOf([])
      },
    },
  })
  await withPort(
    stub,
    async (port) => {
      const error = await refusalOf(() => port.message("work", { chat: "999", id: 1 }))
      assert.equal(error.code, "UNAVAILABLE")
      assert.equal(error.what, "Telegram could not be reached")
      assert.equal(listCalls, 1)
      failList = false
      assertRefusal(await refusalOf(() => port.message("work", { chat: "999", id: 1 })), noChat("999"))
      assert.equal(listCalls, 2)
      assert.equal(resolved, true)
    },
    { now: () => 0 },
  )

  let sharedListCalls = 0
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const shared = stubClient({
    handlers: {
      resolvePeer: () => {
        throw new MtPeerNotFoundError("peer is not found in local cache")
      },
      iterDialogs: () => {
        sharedListCalls += 1
        return {
          [Symbol.asyncIterator]() {
            return this
          },
          async next() {
            await gate
            return { done: true, value: undefined }
          },
        }
      },
    },
  })
  await withPort(shared, async (port) => {
    let firstSettled = false
    let secondSettled = false
    let firstError: SourceError | undefined
    let secondError: SourceError | undefined
    const first = refusalOf(() => port.message("work", { chat: "999", id: 1 })).then((error) => {
      firstSettled = true
      firstError = error
    })
    const second = refusalOf(() => port.message("work", { chat: "998", id: 1 })).then((error) => {
      secondSettled = true
      secondError = error
    })
    for (let turn = 0; turn < 50 && sharedListCalls < 1; turn += 1) await Promise.resolve()
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(sharedListCalls, 1)
    assert.equal(firstSettled, false)
    assert.equal(secondSettled, false)
    assert.ok(release !== undefined)
    release()
    await Promise.all([first, second])
    assert.ok(firstError !== undefined)
    assert.ok(secondError !== undefined)
    assertRefusal(firstError, noChat("999"))
    assertRefusal(secondError, noChat("998"))
    assert.equal(sharedListCalls, 1)
  })
})

test("search with fromId and invite resolve a missing user once through the shared refill before searching or writing", async () => {
  let searchListCalls = 0
  let fromResolved = false
  const searchStub = stubClient({
    handlers: {
      resolvePeer: (peer) => {
        if (peer === 2000101 && !fromResolved) {
          throw new MtPeerNotFoundError("peer is not found in local cache")
        }
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        searchListCalls += 1
        fromResolved = true
        return asyncIterableOf([])
      },
      searchMessages: (params) => {
        const held = params as { readonly offset?: number }
        if (held.offset !== undefined) {
          assert.equal(held.offset, 7)
          return paginated([], undefined, 1)
        }
        assert.deepEqual(params, {
          query: "",
          chatId: -4000303,
          limit: 2,
          fromUser: 2000101,
        })
        return paginated([messageOfStub({ id: 7, date: new Date("2026-12-15T12:00:00Z") })], undefined, 1)
      },
    },
  })
  await withPort(searchStub, async (port) => {
    const answer = await port.search("work", {
      query: "",
      chat: "-4000303",
      fromId: "2000101",
      limit: 1,
    })
    assert.deepEqual(answer.messages.map((message) => message.id), [7])
  })
  assert.equal(searchListCalls, 1)
  assert.equal(searchStub.callsOf("resolvePeer").length, 3)
  assert.equal(searchStub.callsOf("searchMessages").length, 2)

  const resolveOrder: unknown[] = []
  let inviteListCalls = 0
  let inviteResolved = false
  let inviteCalls = 0
  const inviteStub = stubClient({
    handlers: {
      resolvePeer: (peer) => {
        resolveOrder.push(peer)
        if (peer === 2 && !inviteResolved) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        inviteListCalls += 1
        inviteResolved = true
        return asyncIterableOf([])
      },
      addChatMembers: () => {
        inviteCalls += 1
        return []
      },
    },
  })
  await withPort(inviteStub, async (port) => {
    await port.invite("work", { chat: "-4000303", user: "2" })
  })
  assert.deepEqual(resolveOrder, [-4000303, 2, 2])
  assert.equal(inviteListCalls, 1)
  assert.equal(inviteCalls, 1)

  let missingListCalls = 0
  let missingInvites = 0
  const missingStub = stubClient({
    handlers: {
      resolvePeer: (peer) => {
        if (peer === 2) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        missingListCalls += 1
        return asyncIterableOf([])
      },
      addChatMembers: () => {
        missingInvites += 1
        return []
      },
    },
  })
  await withPort(missingStub, async (port) => {
    assertRefusal(
      await refusalOf(() => port.invite("work", { chat: "-4000303", user: "2" })),
      noUser("2"),
    )
  })
  assert.equal(missingListCalls, 1)
  assert.equal(missingInvites, 0)
})

test("search with a missing fromId user refuses with the person helper", async () => {
  let listCalls = 0
  const stub = stubClient({
    handlers: {
      resolvePeer: (peer) => {
        if (peer === 9999999) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        listCalls += 1
        return asyncIterableOf([])
      },
    },
  })
  await withPort(stub, async (port) => {
    const error = await refusalOf(() =>
      port.search("work", { query: "", chat: "-4000303", fromId: "9999999", limit: 1 }),
    )
    assertRefusal(error, noUser("9999999"))
    assert.equal(error.what.includes("no chat"), false)
  })
  assert.equal(listCalls, 1)
})

test("a replacement client starts with no chat-list refill throttle from the old client", async () => {
  const stored: { readonly work?: { readonly session: string; readonly registration: typeof REGISTRATION } } = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  let clock = 0
  let firstListed = 0
  let firstResolved = false
  const first = stubClient({
    handlers: {
      resolvePeer: () => {
        if (!firstResolved) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        firstListed += 1
        firstResolved = true
        return asyncIterableOf([])
      },
      getMessages: (_peer, id) => [messageOfStub({ id })],
    },
  })
  let secondListed = 0
  let secondResolved = false
  const second = stubClient({
    handlers: {
      resolvePeer: () => {
        if (!secondResolved) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        secondListed += 1
        secondResolved = true
        return asyncIterableOf([])
      },
      getMessages: (_peer, id) => [messageOfStub({ id })],
    },
  })
  let opens = 0
  const current = { ...stored }
  const connections = createConnections({
    sessions: async () => current.work,
    open: () => {
      opens += 1
      return opens === 1 ? first.client : second.client
    },
  })
  try {
    const port = createAdapter(connections, { now: () => clock })
    assert.equal((await port.message("work", { chat: "999", id: 1 }))?.id, 1)
    assert.equal(firstListed, 1)
    clock = 1
    current.work = { session: "fake-session-2", registration: REGISTRATION }
    assert.equal((await port.message("work", { chat: "998", id: 2 }))?.id, 2)
    assert.equal(secondListed, 1)
    assert.equal(opens, 2)
  } finally {
    await connections.dispose()
  }
})

test("a replacement client does not wait on the old client's chat-list refill", async () => {
  const stored: { readonly work?: { readonly session: string; readonly registration: typeof REGISTRATION } } = {
    work: { session: "fake-session-1", registration: REGISTRATION },
  }
  let releaseOld: (() => void) | undefined
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve
  })
  let oldListed = 0
  const oldStub = stubClient({
    handlers: {
      resolvePeer: () => {
        throw new MtPeerNotFoundError("peer is not found in local cache")
      },
      iterDialogs: () => {
        oldListed += 1
        return {
          [Symbol.asyncIterator]() {
            return this
          },
          async next() {
            await oldGate
            return { done: true, value: undefined }
          },
        }
      },
    },
  })
  let freshListed = 0
  let freshResolved = false
  const freshStub = stubClient({
    handlers: {
      resolvePeer: () => {
        if (!freshResolved) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        freshListed += 1
        freshResolved = true
        return asyncIterableOf([])
      },
      getMessages: (_peer, id) => [messageOfStub({ id })],
    },
  })
  let opens = 0
  const current = { ...stored }
  const connections = createConnections({
    sessions: async () => current.work,
    open: () => {
      opens += 1
      return opens === 1 ? oldStub.client : freshStub.client
    },
  })
  try {
    const port = createAdapter(connections)
    const oldCall = port.message("work", { chat: "999", id: 1 }).catch(() => undefined)
    for (let turn = 0; turn < 50 && oldListed === 0; turn += 1) await Promise.resolve()
    assert.equal(oldListed, 1)
    current.work = { session: "fake-session-2", registration: REGISTRATION }
    let freshSettled = false
    const freshCall = port.message("work", { chat: "998", id: 2 }).then((message) => {
      freshSettled = true
      return message
    })
    for (let turn = 0; turn < 50 && !freshSettled; turn += 1) await Promise.resolve()
    assert.equal(freshSettled, true)
    assert.equal(freshListed, 1)
    assert.equal((await freshCall)?.id, 2)
    releaseOld?.()
    await oldCall
  } finally {
    releaseOld?.()
    await connections.dispose()
  }
})

test("a caller's abort signal ends its wait on a shared chat-list refill at once", async () => {
  let releaseRefill: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    releaseRefill = resolve
  })
  let listCalls = 0
  let resolved = false
  const stub = stubClient({
    handlers: {
      resolvePeer: () => {
        if (!resolved) throw new MtPeerNotFoundError("peer is not found in local cache")
        return { _: "inputPeerSelf" }
      },
      iterDialogs: () => {
        listCalls += 1
        return {
          [Symbol.asyncIterator]() {
            return this
          },
          async next() {
            await gate
            resolved = true
            return { done: true, value: undefined }
          },
        }
      },
      getMessages: (_peer, id) => [messageOfStub({ id })],
    },
  })
  await withPort(stub, async (port) => {
    const controller = new AbortController()
    const first = port.message("work", { chat: "999", id: 1 }, controller.signal)
    const second = port.message("work", { chat: "998", id: 2 })
    for (let turn = 0; turn < 50 && listCalls < 1; turn += 1) await Promise.resolve()
    assert.equal(listCalls, 1)
    await Promise.resolve()
    let aborted = false
    let stopped: SourceError | undefined
    const firstOutcome = refusalOf(() => first).then((error) => {
      aborted = true
      stopped = error
    })
    controller.abort()
    for (let turn = 0; turn < 50 && !aborted; turn += 1) await Promise.resolve()
    assert.equal(aborted, true)
    assert.ok(stopped !== undefined)
    assertRefusal(stopped, failure("UNAVAILABLE", "the call was stopped", "Try again if you still need it."))
    assert.equal(listCalls, 1)
    releaseRefill?.()
    await firstOutcome
    assert.equal((await second)?.id, 2)
    assert.equal(listCalls, 1)
  })
})

test("sendFiles uses sendMedia for one file and sendMediaGroup for two", async () => {
  const mediaCalls: unknown[] = []
  let groupCalls = 0
  const stub = stubClient({
    handlers: {
      sendMedia: (_peer, media) => {
        mediaCalls.push(media)
        return { id: 30, date: new Date("2026-12-16T10:00:00Z") }
      },
      sendMediaGroup: () => {
        groupCalls += 1
        return []
      },
    },
  })
  await withPort(stub, async (port) => {
    const sent = await port.sendFiles("work", {
      chat: "-4000303",
      caption: "One",
      files: [{ name: "one.txt", bytes: new Uint8Array([1, 2]) }],
    })
    assert.deepEqual(sent, { ids: [30], date: at("2026-12-16T10:00:00Z") })
    await port.sendFiles("work", {
      chat: "-4000303",
      caption: "Two",
      files: [
        { name: "one.txt", bytes: new Uint8Array([1]) },
        { name: "two.txt", bytes: new Uint8Array([2]) },
      ],
    })
  })
  assert.equal(mediaCalls.length, 1)
  assert.equal(groupCalls, 1)
  assert.equal(stub.callsOf("sendMedia").length, 1)
  assert.equal(stub.callsOf("sendMediaGroup").length, 1)
})
