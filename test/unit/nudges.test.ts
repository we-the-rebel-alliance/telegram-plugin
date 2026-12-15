import assert from "node:assert/strict"
import { test } from "node:test"
import type { Bus, BusEmitResult } from "@we-the-rebel-alliance/plugin-contract/bus"
import { createNudges } from "../../src/nudges.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramPort } from "../../src/provider/port.ts"
import { fakeTelegram, type FakeTelegram } from "../support/fake.ts"
import { recordingBus, run, runtimeFor, type RunOptions } from "../support/handlers.ts"
import { manualTiming } from "../support/timing.ts"

const GROUP = "-1000000700000001"
const PRIYA = "2100101"
const KAI = "2000101"
const KAI_SENDER = { id: KAI, name: "Kai Example", username: "kaiexample" }
const PRIYA_SENDER = { id: PRIYA, name: "Priya Example", username: "priyaexample" }

type Call = (
  method: Parameters<typeof run>[1],
  input?: Readonly<Record<string, unknown>>,
  account?: string,
  options?: RunOptions,
) => Promise<unknown>

function harness(provider: FakeTelegram = fakeTelegram()) {
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider })
  const call: Call = (method, input = {}, account = "work", options = {}) =>
    run(runtime, method, input, account, { ok: true, agents: [] }, { ...options, nudges })
  const watches = () => provider.calls.filter((entry) => entry.method === "watch")
  const stops = () => provider.calls.filter((entry) => entry.method === "unwatch")
  return { provider, timing, nudges, bus, emitted, runtime, call, watches, stops }
}

function capabilitiesOf(emitted: ReadonlyArray<{ readonly data: unknown }>): string[] {
  return emitted.map((entry) => String((entry.data as Record<string, unknown>)["capability"])).sort()
}

test("a new group message emits one changed nudge after 2000 ms", async () => {
  const { provider, timing, emitted, call } = harness()
  await call("chats_list", {}, "work")
  provider.arrive("work", { chatId: GROUP, text: "Hello group", from: KAI_SENDER, mentioned: false })
  timing.tick(1999)
  assert.deepEqual(emitted, [])
  timing.tick(1)
  assert.deepEqual(emitted, [
    {
      event: "changed",
      data: { capability: "telegram.chats", account: "work", reason: "message" },
    },
  ])
  timing.tick(2000)
  assert.equal(emitted.length, 1)
})

test("a private chat adds telegram.direct, a mention adds telegram.mentions, and a plain group message emits only telegram.chats", async () => {
  {
    const { provider, timing, emitted, call } = harness()
    await call("chats_list", {}, "work")
    provider.arrive("work", { chatId: PRIYA, text: "Hello private", from: PRIYA_SENDER })
    timing.tick(2000)
    assert.deepEqual(capabilitiesOf(emitted), ["telegram.chats", "telegram.direct"])
  }
  {
    const { provider, timing, emitted, call } = harness()
    await call("chats_list", {}, "work")
    provider.arrive("work", { chatId: GROUP, text: "Bo, a mention", from: KAI_SENDER, mentioned: true })
    timing.tick(2000)
    assert.deepEqual(capabilitiesOf(emitted), ["telegram.chats", "telegram.mentions"])
  }
  {
    const { provider, timing, emitted, call } = harness()
    await call("chats_list", {}, "work")
    provider.arrive("work", { chatId: GROUP, text: "No mention", from: KAI_SENDER, mentioned: false })
    timing.tick(2000)
    assert.deepEqual(capabilitiesOf(emitted), ["telegram.chats"])
  }
})

test("every nudge has exactly the three fields and carries no message text, sender name or chat title", async () => {
  const { provider, timing, emitted, call } = harness()
  await call("chats_list", {}, "work")
  provider.arrive("work", {
    chatId: GROUP,
    text: "A distinctive message text",
    from: { id: KAI, name: "Distinctive Sender Name" },
    mentioned: true,
  })
  timing.tick(2000)
  assert.equal(emitted.length, 2)
  for (const entry of emitted) {
    assert.equal(entry.event, "changed")
    assert.ok(typeof entry.data === "object" && entry.data !== null && !Array.isArray(entry.data))
    const data = entry.data as Record<string, unknown>
    assert.deepEqual(Object.keys(data).sort(), ["account", "capability", "reason"])
    assert.equal(data["account"], "work")
    assert.equal(data["reason"], "message")
  }
  const json = JSON.stringify(emitted)
  for (const absent of ["distinctive", "Distinctive Sender Name", "Bo Team"]) {
    assert.equal(json.includes(absent), false, absent)
  }
})

test("fifty messages inside one second coalesce, a note in the last second emits again after 1000 ms, then quiet", async () => {
  const { provider, timing, emitted, call } = harness()
  await call("chats_list", {}, "work")
  for (let index = 0; index < 50; index += 1) {
    provider.arrive("work", { chatId: PRIYA, text: `Burst ${index}`, from: PRIYA_SENDER, mentioned: true })
    if (index < 49) timing.tick(20)
  }
  timing.tick(20)
  assert.equal(timing.now(), 1000)
  assert.equal(emitted.length, 0)

  timing.tick(500)
  provider.arrive("work", { chatId: PRIYA, text: "Last second", from: PRIYA_SENDER, mentioned: true })
  timing.tick(499)
  assert.equal(timing.now(), 1999)
  assert.equal(emitted.length, 0)
  timing.tick(1)
  assert.equal(timing.now(), 2000)
  assert.equal(emitted.length, 3)
  assert.deepEqual(capabilitiesOf(emitted), ["telegram.chats", "telegram.direct", "telegram.mentions"])

  timing.tick(999)
  assert.equal(emitted.length, 3)
  timing.tick(1)
  assert.equal(timing.now(), 3000)
  assert.equal(emitted.length, 6)
  assert.deepEqual(capabilitiesOf(emitted.slice(3)), ["telegram.chats", "telegram.direct", "telegram.mentions"])

  timing.tick(10000)
  assert.equal(emitted.length, 6)
})

test("a second note at 999 or 1000 ms does not rearm, and one at 1001 ms does", async () => {
  const cases: ReadonlyArray<readonly [number, number]> = [
    [999, 1],
    [1000, 1],
    [1001, 2],
  ]
  for (const [offset, expected] of cases) {
    const { provider, timing, emitted, call } = harness()
    await call("chats_list", {}, "work")
    provider.arrive("work", { chatId: GROUP, text: "First", from: KAI_SENDER, mentioned: false })
    timing.tick(offset)
    provider.arrive("work", { chatId: GROUP, text: "Second", from: KAI_SENDER, mentioned: false })
    timing.tick(2000 - offset)
    assert.equal(timing.now(), 2000, `offset ${offset}`)
    assert.equal(emitted.length, 1, `offset ${offset}`)
    timing.tick(1000)
    assert.equal(timing.now(), 3000, `offset ${offset}`)
    assert.equal(emitted.length, expected, `offset ${offset}`)
    timing.tick(2000)
    assert.equal(emitted.length, expected, `offset ${offset}`)
  }
})

test("an early-only burst emits once and stays quiet past 4000 ms", async () => {
  const { provider, timing, emitted, call } = harness()
  await call("chats_list", {}, "work")
  provider.arrive("work", { chatId: GROUP, text: "Early one", from: KAI_SENDER })
  timing.tick(100)
  provider.arrive("work", { chatId: GROUP, text: "Early two", from: KAI_SENDER })
  timing.tick(100)
  provider.arrive("work", { chatId: GROUP, text: "Early three", from: KAI_SENDER })
  timing.tick(1800)
  assert.equal(timing.now(), 2000)
  assert.equal(emitted.length, 1)
  timing.tick(2000)
  assert.equal(timing.now(), 4000)
  assert.equal(emitted.length, 1)
  timing.tick(1000)
  assert.equal(emitted.length, 1)
})

test("the service chat and a service sender emit no nudge", async () => {
  const { provider, timing, emitted, call } = harness()
  await call("chats_list", {}, "personal")
  provider.arrive("personal", {
    chatId: SERVICE_CHAT_ID,
    text: "A login code",
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
    mentioned: true,
  })
  provider.arrive("personal", {
    chatId: KAI,
    text: "A service sender elsewhere",
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
    mentioned: true,
  })
  timing.tick(10000)
  assert.deepEqual(emitted, [])
})

test("nothing is watched before the first call, then one watch starts for the used alias only", async () => {
  const { timing, call, watches } = harness()
  assert.deepEqual(watches(), [])
  await call("chats_list", {}, "work")
  assert.deepEqual(
    watches().map((entry) => entry.alias),
    ["work"],
  )
  for (let index = 0; index < 10; index += 1) await call("chats_list", {}, "work")
  assert.deepEqual(
    watches().map((entry) => entry.alias),
    ["work"],
  )
  timing.tick(5000)
})

test("a signed-out alias is not watched and its failing call starts no watch", async () => {
  const provider = fakeTelegram({ signedOut: ["work"] })
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  nudges.bindBus(recordingBus().bus)
  const runtime = runtimeFor(undefined, { provider })
  await assert.rejects(
    () => run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges }),
    /NEEDS_SIGN_IN/,
  )
  await assert.rejects(
    () => run(runtime, "probe", {}, "work", { ok: true, agents: [] }, { nudges }),
    /NEEDS_SIGN_IN/,
  )
  assert.equal(provider.calls.filter((entry) => entry.method === "watch").length, 0)
  await run(runtime, "chats_list", {}, "personal", { ok: true, agents: [] }, { nudges })
  assert.deepEqual(
    provider.calls.filter((entry) => entry.method === "watch").map((entry) => entry.alias),
    ["personal"],
  )
  nudges.dispose()
})

test("a signed-in alias is watched only after the triggering call resolves", async () => {
  const base = fakeTelegram()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const port: TelegramPort = {
    ...base,
    async chats(alias, input, signal) {
      await gate
      return base.chats(alias, input, signal)
    },
  }
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  nudges.bindBus(recordingBus().bus)
  const runtime = runtimeFor(undefined, { provider: port })
  const pending = run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(base.calls.filter((entry) => entry.method === "watch").length, 0)
  release()
  await pending
  assert.deepEqual(
    base.calls.filter((entry) => entry.method === "watch").map((entry) => entry.alias),
    ["work"],
  )
  nudges.dispose()
})

test("concurrent first calls start one watch while it is pending", async () => {
  const base = fakeTelegram()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let attempts = 0
  const port: TelegramPort = {
    ...base,
    async watch(alias, listener, signal) {
      attempts += 1
      await gate
      return base.watch(alias, listener, signal)
    },
  }
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  nudges.bindBus(recordingBus().bus)
  const runtime = runtimeFor(undefined, { provider: port })
  await Promise.all(
    Array.from({ length: 4 }, () =>
      run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges }),
    ),
  )
  assert.equal(attempts, 1)
  release()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(attempts, 1)
  nudges.dispose()
})

test("dispose stops a watch that resolves after dispose", async () => {
  const base = fakeTelegram()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let attempts = 0
  const port: TelegramPort = {
    ...base,
    async watch(alias, listener, signal) {
      attempts += 1
      await gate
      return base.watch(alias, listener, signal)
    },
  }
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  nudges.bindBus(recordingBus().bus)
  const runtime = runtimeFor(undefined, { provider: port })
  await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  assert.equal(attempts, 1)
  nudges.dispose()
  release()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(attempts, 1)
  assert.deepEqual(
    base.calls.filter((entry) => entry.method === "watch").map((entry) => entry.alias),
    ["work"],
  )
  assert.equal(base.calls.filter((entry) => entry.method === "unwatch").length, 1)
})

test("a watch that rejects once leaves the answer intact and is retried on the next successful call", async () => {
  const base = fakeTelegram()
  let watches = 0
  const port: TelegramPort = {
    ...base,
    watch(alias, listener, signal) {
      watches += 1
      if (watches === 1) return Promise.reject(new Error("watch unavailable"))
      return base.watch(alias, listener, signal)
    },
  }
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  nudges.bindBus(recordingBus().bus)
  const runtime = runtimeFor(undefined, { provider: port })
  const first = await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  assert.ok(first !== undefined)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(watches, 1)
  const second = await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  assert.ok(second !== undefined)
  assert.equal(watches, 2)
  await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  assert.equal(watches, 2)
  nudges.dispose()
})

test("two accounts are watched independently and each nudge names its own alias", async () => {
  const { provider, timing, emitted, call } = harness()
  await call("chats_list", {}, "work")
  await call("chats_list", {}, "personal")
  provider.arrive("work", { chatId: GROUP, text: "Work hello", from: KAI_SENDER })
  provider.arrive("personal", { chatId: KAI, text: "Personal hello", from: KAI_SENDER, mentioned: true })
  timing.tick(2000)
  const pairs = emitted
    .map((entry) => {
      const data = entry.data as Record<string, unknown>
      return `${String(data["account"])}:${String(data["capability"])}`
    })
    .sort()
  assert.deepEqual(pairs, [
    "personal:telegram.chats",
    "personal:telegram.direct",
    "personal:telegram.mentions",
    "work:telegram.chats",
  ])
})

test("a nudge that fires before the bus is bound is dropped and later notes still emit", async () => {
  const fake = fakeTelegram()
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const runtime = runtimeFor(undefined, { provider: fake })
  const call: Call = (method, input = {}, account = "work") =>
    run(runtime, method, input, account, { ok: true, agents: [] }, { nudges })
  await call("chats_list", {}, "work")
  fake.arrive("work", { chatId: GROUP, text: "Before bind", from: KAI_SENDER })
  timing.tick(2000)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  timing.tick(2000)
  assert.deepEqual(emitted, [])
  fake.arrive("work", { chatId: GROUP, text: "After bind", from: KAI_SENDER })
  timing.tick(2000)
  assert.equal(emitted.length, 1)
  nudges.dispose()
})

test("an emit that refuses or throws does not break the next nudge", async () => {
  const fake = fakeTelegram()
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const delivered: unknown[] = []
  let calls = 0
  const bus: Bus = {
    name: "telegram",
    emit(_event, data): Promise<BusEmitResult> {
      calls += 1
      if (calls === 1) return Promise.resolve({ ok: false, reason: "unavailable" })
      if (calls === 2) throw new Error("the bus failed")
      delivered.push(data)
      return Promise.resolve({ ok: true })
    },
  }
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: fake })
  await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  fake.arrive("work", { chatId: GROUP, text: "One", from: KAI_SENDER })
  timing.tick(2000)
  assert.equal(calls, 1)
  fake.arrive("work", { chatId: GROUP, text: "Two", from: KAI_SENDER })
  timing.tick(2000)
  assert.equal(calls, 2)
  fake.arrive("work", { chatId: GROUP, text: "Three", from: KAI_SENDER })
  timing.tick(2000)
  assert.equal(calls, 3)
  assert.deepEqual(delivered, [{ capability: "telegram.chats", account: "work", reason: "message" }])
  await Promise.resolve()
  nudges.dispose()
})

test("a successful probe starts the watch on its first port call", async () => {
  const { call, watches } = harness()
  await call("probe", {}, "work")
  assert.deepEqual(
    watches().map((entry) => entry.alias),
    ["work"],
  )
})

test("a successful commit_send and a direct observed send each start the watch", async () => {
  {
    const base = fakeTelegram()
    const preview = await run(runtimeFor(undefined, { provider: base }), "plan_send", { to: GROUP, text: "Hello group" }, "work")
    assert.equal(base.calls.filter((entry) => entry.method === "watch").length, 0)
    const timing = manualTiming()
    const nudges = createNudges(timing.timing)
    nudges.bindBus(recordingBus().bus)
    await run(
      runtimeFor(undefined, { provider: base }),
      "commit_send",
      { planId: "plan_test" },
      "work",
      { ok: true, agents: [] },
      { plan: preview, nudges },
    )
    assert.deepEqual(
      base.calls.filter((entry) => entry.method === "watch").map((entry) => entry.alias),
      ["work"],
    )
    nudges.dispose()
  }
  {
    const base = fakeTelegram()
    const timing = manualTiming()
    const nudges = createNudges(timing.timing)
    nudges.bindBus(recordingBus().bus)
    await nudges.observe(base).send("work", { chat: GROUP, text: "Observed send" })
    assert.deepEqual(
      base.calls.filter((entry) => entry.method === "watch").map((entry) => entry.alias),
      ["work"],
    )
    nudges.dispose()
  }
})

test("an emit whose promise rejects does not break the next emit", async () => {
  const fake = fakeTelegram()
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const delivered: unknown[] = []
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on("unhandledRejection", onUnhandled)
  try {
    let calls = 0
    const bus: Bus = {
      name: "telegram",
      emit(_event, data): Promise<BusEmitResult> {
        calls += 1
        if (calls === 1) return Promise.reject(new Error("the bus rejected"))
        delivered.push(data)
        return Promise.resolve({ ok: true })
      },
    }
    nudges.bindBus(bus)
    const runtime = runtimeFor(undefined, { provider: fake })
    await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
    fake.arrive("work", { chatId: GROUP, text: "One", from: KAI_SENDER })
    timing.tick(2000)
    assert.equal(calls, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
    fake.arrive("work", { chatId: GROUP, text: "Two", from: KAI_SENDER })
    timing.tick(2000)
    assert.equal(calls, 2)
    assert.deepEqual(delivered, [{ capability: "telegram.chats", account: "work", reason: "message" }])
  } finally {
    process.off("unhandledRejection", onUnhandled)
    nudges.dispose()
  }
})

test("dispose stops each watch once, clears pending timers and emits nothing later", async () => {
  const { provider, timing, emitted, nudges, call, watches, stops } = harness()
  await call("chats_list", {}, "work")
  await Promise.resolve()
  provider.arrive("work", { chatId: GROUP, text: "Pending", from: KAI_SENDER })
  timing.tick(500)
  nudges.dispose()
  nudges.dispose()
  assert.equal(stops().length, 1)
  assert.equal(stops()[0]?.alias, "work")
  timing.tick(5000)
  provider.arrive("work", { chatId: GROUP, text: "Later", from: KAI_SENDER })
  timing.tick(5000)
  assert.deepEqual(emitted, [])
  await call("chats_list", {}, "personal")
  assert.equal(watches().filter((entry) => entry.alias === "personal").length, 0)
})

test("nudge timers call unref and dispose clears them", async () => {
  const fake = fakeTelegram()
  let unrefd = 0
  const handles: Array<{ unref(): void }> = []
  const cleared: unknown[] = []
  const nudges = createNudges({
    now: () => 0,
    setTimeout: () => {
      const handle = {
        unref() {
          unrefd += 1
        },
      }
      handles.push(handle)
      return handle
    },
    clearTimeout: (handle) => {
      cleared.push(handle)
    },
  })
  nudges.bindBus(recordingBus().bus)
  const runtime = runtimeFor(undefined, { provider: fake })
  await run(runtime, "chats_list", {}, "work", { ok: true, agents: [] }, { nudges })
  fake.arrive("work", { chatId: GROUP, text: "One timer", from: KAI_SENDER })
  assert.equal(unrefd, 1)
  nudges.dispose()
  assert.deepEqual(cleared, [handles[0]])
})

test("commit_send still emits its send nudges at once beside the message watch", async () => {
  const fake = fakeTelegram()
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const nudgesRecorder = recordingBus()
  nudges.bindBus(nudgesRecorder.bus)
  const callRecorder = recordingBus()
  const runtime = runtimeFor(undefined, { provider: fake })
  const preview = await run(
    runtime,
    "plan_send",
    { to: GROUP, text: "Hello group" },
    "work",
    { ok: true, agents: [] },
    { nudges, bus: callRecorder.bus },
  )
  await run(
    runtime,
    "commit_send",
    { planId: "plan_test" },
    "work",
    { ok: true, agents: [] },
    { plan: preview, nudges, bus: callRecorder.bus },
  )
  assert.deepEqual(
    callRecorder.emitted.map((entry) => entry.data),
    [{ capability: "telegram.chats", account: "work", reason: "send" }],
  )
  assert.equal(nudgesRecorder.emitted.length, 0)
  timing.tick(2000)
  assert.deepEqual(
    nudgesRecorder.emitted.map((entry) => entry.data),
    [{ capability: "telegram.chats", account: "work", reason: "message" }],
  )
  nudges.dispose()
})
