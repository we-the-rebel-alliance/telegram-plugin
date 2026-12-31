/**
 * The packed npm tarball as a host loads it: its `dist/index.js` server entry and exported paths, the registered
 * integrations, skills, tools and RPC methods, and account selection before any provider call. The host context is a
 * synthetic one and no credential, sign-in or network request is made.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { createTestHost } from "../support/register.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

interface PackedPackage {
  readonly directory: string
  readonly pkg: {
    readonly name: string
    readonly version: string
    readonly capabilities: {
      readonly methods: Record<string, unknown>
    }
  }
  cleanup(): void
}

/** Pack the plugin once, extract the tarball and return the extracted package directory. */
function packPlugin(): PackedPackage {
  const outer = mkdtempSync(join(tmpdir(), "tg-packed-sweep-"))
  try {
    const output = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", outer], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    })
    const parsed = JSON.parse(output) as ReadonlyArray<{ readonly filename?: unknown }>
    const filename = parsed[0]?.filename
    assert.equal(typeof filename, "string", "npm pack answers a tarball filename")
    if (typeof filename !== "string") throw new Error("npm pack answered no filename")
    execFileSync("tar", ["-xzf", join(outer, filename), "-C", outer])
    const directory = join(outer, "package")
    // The host supplies @opencode/plugin at run time; the tarball itself carries no runtime dependency.
    symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "dir")
    const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as PackedPackage["pkg"]
    return {
      directory,
      pkg,
      cleanup() {
        rmSync(outer, { recursive: true, force: true })
      },
    }
  } catch (error) {
    rmSync(outer, { recursive: true, force: true })
    throw error
  }
}

interface Doors {
  readonly ctx: Record<string, unknown>
  readonly integrations: string[]
  readonly namespaces: string[]
  readonly tools: string[]
  readonly rpcID: string
  readonly rpcMethods: string[]
  readonly skills: string[]
  readonly mcpCalls: string[]
  readonly connectionActive: string[]
  readonly connectionResolved: string[]
  readonly call: (method: string, input: unknown) => Promise<unknown>
  dispose(): Promise<void>
}

/** A minimal synthetic OpenCode context that records what `plugin.setup` installs. */
function doors(host: ReturnType<typeof createTestHost>): Doors {
  const integrations: string[] = []
  const namespaces: string[] = []
  const tools: string[] = []
  const skills: string[] = []
  const mcpCalls: string[] = []
  const connectionActive: string[] = []
  const connectionResolved: string[] = []
  // A host connection with no stored credential is an unsigned-in Telegram account. No host connection at all is an
  // absent host session. Both answer NEEDS_SIGN_IN for their own alias and neither falls through to the other.
  const hostConnections = new Map<string, { readonly integrationID: string }>([
    ["telegram-personal", { integrationID: "telegram-personal" }],
  ])
  let rpcID = ""
  let rpcMethods: Record<string, (raw: unknown, call: unknown) => Promise<unknown>> = {}
  const agents: Array<{ readonly id: string; readonly permissions: PermissionRule[] }> = [{ id: "build", permissions: [] }]
  const context = {
    app: { version: "2.6.7" },
    principal: host.principal,
    options: { accounts: { work: {}, personal: {} }, access: "all" },
    integration: {
      async reload() {},
      connection: {
        async active(integrationID: string) {
          connectionActive.push(integrationID)
          return hostConnections.get(integrationID)
        },
        async resolve(connection: { readonly integrationID: string }) {
          connectionResolved.push(connection.integrationID)
          return undefined
        },
      },
      async transform(
        callback: (editor: {
          update(id: string, change: (integration: { id: string; name: string }) => void): void
          method: { update(registration: unknown): void }
        }) => void,
      ) {
        callback({
          update(id, change) {
            integrations.push(id)
            change({ id, name: "" })
          },
          method: { update() {} },
        })
        return { dispose: async () => undefined }
      },
    },
    mcp: {
      async transform() {
        mcpCalls.push("transform")
        return { dispose: async () => undefined }
      },
    },
    skill: {
      async transform(callback: (editor: { add(skill: { readonly id?: unknown; readonly name?: unknown }): void }) => void) {
        callback({
          add(skill) {
            skills.push(String(skill.name ?? skill.id ?? ""))
          },
        })
        return { dispose: async () => undefined }
      },
    },
    agent: {
      async list() {
        return { data: agents }
      },
      async get({ agentID }: { readonly agentID: string }) {
        return { data: { permissions: agents.find((agent) => agent.id === agentID)?.permissions ?? [] } }
      },
      async transform(
        callback: (editor: {
          list(): typeof agents
          update(id: string, change: (agent: { readonly id: string; readonly permissions: PermissionRule[] }) => void): void
        }) => void,
      ) {
        callback({
          list: () => agents,
          update(id, change) {
            const agent = agents.find((held) => held.id === id)
            if (agent !== undefined) change(agent)
          },
        })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      async transform(
        callback: (editor: {
          namespace(value: { readonly name: string }): void
          add(tool: { readonly name: string }): void
          list(): Array<{ readonly id: string; readonly options?: unknown }>
          update(id: string, change: (tool: { readonly name: string }) => void): void
        }) => void,
      ) {
        callback({
          namespace(value) {
            namespaces.push(value.name)
          },
          add(tool) {
            tools.push(tool.name)
          },
          list() {
            return tools.map((id) => ({ id }))
          },
          update() {},
        })
        return { dispose: async () => undefined }
      },
    },
    session: {
      async get() {
        return { agent: "build", permissions: [] }
      },
    },
    permission: {
      async hook() {
        return { dispose: async () => undefined }
      },
      async assert() {
        return undefined
      },
      async list() {
        return []
      },
      async reply() {
        return undefined
      },
    },
    rpc: {
      async register(definition: unknown, handlers: unknown) {
        const held = definition as { readonly id?: string; readonly methods: Record<string, unknown> }
        const table = handlers as Record<string, (raw: unknown, call: unknown) => Promise<unknown>>
        rpcID = held.id ?? ""
        rpcMethods = Object.fromEntries(
          Object.keys(held.methods).flatMap((method) => {
            const handler = table[method]
            return handler === undefined ? [] : [[method, handler] as const]
          }),
        )
        return {
          events: {
            async emit() {},
          },
          async dispose() {
            rpcMethods = {}
          },
        }
      },
    },
  }
  const call = async (method: string, input: unknown) => {
    const entry = rpcMethods[method]
    if (entry === undefined) throw new Error(`setup registered no RPC method ${method}`)
    const answer = await entry({ sessionID: "ses_packed", input: input ?? {} }, {
      signal: new AbortController().signal,
      error(_type: "failed", message: string, data: { readonly code: string; readonly next: string }) {
        return Object.assign(new Error(message), { data })
      },
    })
    if (answer instanceof Error) throw answer
    return answer
  }
  return {
    ctx: context as unknown as Record<string, unknown>,
    integrations,
    namespaces,
    tools,
    get rpcID() {
      return rpcID
    },
    get rpcMethods() {
      return Object.keys(rpcMethods)
    },
    skills,
    mcpCalls,
    connectionActive,
    connectionResolved,
    call,
    async dispose() {},
  }
}

function refusalCode(error: unknown): string {
  const held = error as { readonly data?: { readonly code?: unknown }; readonly code?: unknown; readonly message?: unknown }
  const message = error instanceof Error ? error.message : String(error)
  return String(held.data?.code ?? held.code ?? /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1] ?? "")
}

test("the packed tarball serves the declared entry points, inventory and skills without a signed-in account", async () => {
  const packed = packPlugin()
  const host = createTestHost()
  const context = doors(host)
  try {
    const resolve = createRequire(join(packed.directory, "package.json")).resolve
    assert.equal(resolve(`${packed.pkg.name}/server`), join(packed.directory, "dist", "index.js"))
    assert.equal(resolve(`${packed.pkg.name}/package.json`), join(packed.directory, "package.json"))
    assert.equal(resolve(`${packed.pkg.name}/presentation.v1.json`), join(packed.directory, "presentation.v1.json"))
    const sourcePackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      readonly name: string
      readonly version: string
    }
    assert.equal(packed.pkg.name, sourcePackage.name)
    assert.equal(packed.pkg.version, sourcePackage.version)

    const entry = (await import(pathToFileURL(join(packed.directory, "dist", "index.js")).href)) as {
      readonly default: {
        readonly id?: string
        setup(context: unknown, register?: typeof host.register): Promise<() => Promise<void>>
      }
    }
    assert.equal(entry.default.id, "telegram")
    const dispose = await entry.default.setup(context.ctx, host.register)
    try {
      const methods = Object.keys(packed.pkg.capabilities.methods).sort()
      assert.ok(methods.length > 0)
      assert.deepEqual([...context.integrations].sort(), ["telegram-personal", "telegram-work"])
      assert.deepEqual(context.namespaces, ["telegram"])
      assert.deepEqual([...context.tools].sort(), methods)
      assert.equal(context.rpcID, "telegram")
      assert.deepEqual([...context.rpcMethods].sort(), methods)
      assert.deepEqual([...context.skills].sort(), ["telegram", "telegram-search"])
      assert.deepEqual(context.mcpCalls, [])

      const status = (await context.call("status", {})) as {
        readonly name: string
        readonly state: string
        readonly accounts: ReadonlyArray<{ readonly alias: string; readonly state: string; readonly integrationID: string }>
      }
      assert.equal(status.name, "telegram")
      assert.equal(status.state, "needs_sign_in")
      assert.deepEqual(
        status.accounts.map((account) => [account.alias, account.state, account.integrationID]),
        [
          ["work", "needs_sign_in", "telegram-work"],
          ["personal", "needs_sign_in", "telegram-personal"],
        ],
      )
      assert.ok(context.connectionActive.includes("telegram-work"), "work has the absent host session path")
      assert.ok(context.connectionActive.includes("telegram-personal"), "personal has a host connection")
      assert.equal(context.connectionResolved.includes("telegram-personal"), true, "personal resolves its unsigned-in credential")
      assert.equal(context.connectionResolved.includes("telegram-work"), false, "work never resolves a credential")

      const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, RegExp?]> = [
        ["probe", {}, "ACCOUNT_REQUIRED", /work, personal/],
        ["probe", { account: "nobodyhere" }, "ACCOUNT_UNKNOWN", /work, personal/],
        ["probe", { account: "work" }, "NEEDS_SIGN_IN", /telegram-work/],
        ["probe", { account: "personal" }, "NEEDS_SIGN_IN", /telegram-personal/],
        ["direct_list", { account: "work", since: "2026-12-01T00:00:00Z" }, "NEEDS_SIGN_IN", /telegram-work/],
        ["plan_send", { account: "work", to: "2000101", text: "Never sent." }, "NEEDS_SIGN_IN", /telegram-work/],
      ]
      for (const [method, input, code, message] of cases) {
        await assert.rejects(
          () => context.call(method, input),
          (error: unknown) => {
            assert.equal(refusalCode(error), code, `${method} ${JSON.stringify(input)}`)
            const text = error instanceof Error ? error.message : String(error)
            if (message !== undefined) assert.match(text, message, method)
            if (code === "NEEDS_SIGN_IN") {
              if (method === "probe" && input["account"] === "personal") {
                assert.match(text, /telegram-personal/)
                assert.equal(text.includes("telegram-work"), false, method)
              } else {
                assert.equal(text.includes("telegram-personal"), false, method)
              }
            }
            return true
          },
        )
      }
    } finally {
      await dispose()
    }
  } finally {
    await context.dispose()
    host.dispose()
    packed.cleanup()
  }
})
