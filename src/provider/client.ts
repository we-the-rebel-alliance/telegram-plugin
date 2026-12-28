/**
 * The one place the bundled Telegram client is constructed and wired.
 *
 * The client uses memory storage because OpenCode stores the session; Node crypto and TCP need no WASM, native addon or
 * extra package. No RPC call is retried and none sleeps through a flood wait. The library's file upload and
 * download calls ask for unlimited per-call retries and flood sleeps, so the first middleware clamps every call's
 * `maxRetryCount` and `floodSleepThreshold` to zero before the flood-waiter and internal-error middlewares see them.
 * Every ordinary call, file upload and download therefore makes one attempt and every wait reaches the caller as
 * RATE_LIMITED. The adapter also bounds each file upload and each download with a separate FILE_DEADLINE_MS abort
 * signal; the send call that follows uploads is not bounded by that deadline and only follows the caller's own signal,
 * so a deadline never reports a write unreached after it has been sent. An abort during the send can still leave the
 * outcome uncertain; ordinary calls have no deadline beyond the caller's signal.
 */
import * as coreClient from "@mtcute/core/client.js"
import { TelegramClient } from "@mtcute/core/client.js"
import {
  IntermediatePacketCodec,
  MemoryStorage,
  networkMiddlewares,
  type ICorePlatform,
  type ITelegramClient,
  type RpcCallMiddleware,
  type TelegramTransport,
} from "@mtcute/core"
import { connectTcp } from "@fuman/node"
import { rememberAccepted } from "./accepted.ts"
import { NodeCryptoProvider } from "./crypto.ts"
import type { TelegramRegistration } from "./sign-in.ts"

/** The structural client the adapter, connections and sign-in code call; tests cast stubs to this type. */
export type LibraryClient = TelegramClient

interface BaseClientOptions {
  readonly apiId: number
  readonly apiHash: string
  readonly storage: MemoryStorage
  readonly crypto: NodeCryptoProvider
  readonly platform: ICorePlatform
  readonly transport: TelegramTransport
  readonly logLevel: number
  readonly updates: false
  readonly network: { readonly middlewares: RpcCallMiddleware[] }
}

/** The library's base client constructor, which its public client entry point exports without a declaration. */
const BaseTelegramClient = (
  coreClient as unknown as {
    readonly BaseTelegramClient: new (options: BaseClientOptions) => ITelegramClient
  }
).BaseTelegramClient

/** A factory that opens one Telegram client for one registration and optional stored session. */
export type ClientOpener = (
  registration: TelegramRegistration,
  session?: string,
  alias?: string,
) => LibraryClient | Promise<LibraryClient>

/** The library logs nothing, whatever its code wants to report. */
const platform: ICorePlatform = {
  beforeExit: () => () => undefined,
  log: () => undefined,
  getDefaultLogLevel: () => 0,
  getDeviceModel: () => "OpenCode Telegram plugin",
}

/** TCP transport using Node sockets, with no-delay and keep-alive set on every connection. */
const Tcp: TelegramTransport = {
  async connect(dc, abortSignal) {
    const connection = await connectTcp({ address: dc.ipAddress, port: dc.port }, abortSignal)
    connection.setNoDelay(true)
    connection.setKeepAlive(true)
    return connection
  },
  packetCodec() {
    return new IntermediatePacketCodec()
  },
}

/**
 * Clamp per-call retry and flood settings before the standard middlewares run. The library passes Infinity for uploads
 * and downloads, which would otherwise override the no-retry configuration and loop or sleep through a wait.
 */
const singleAttempt: RpcCallMiddleware = (ctx, next) =>
  next({
    ...ctx,
    params: {
      ...(ctx.params ?? {}),
      maxRetryCount: 0,
      floodSleepThreshold: 0,
    },
  })

/** The complete RPC middleware stack, with a single attempt and no flood sleep for every call. */
export function requestMiddlewares(): RpcCallMiddleware[] {
  return [
    singleAttempt,
    rememberAccepted,
    ...networkMiddlewares.basic({
      floodWaiter: {
        // maxRetries 0 means the retry loop runs once, maxWait 0 means no FLOOD_WAIT is slept, and store false keeps no
        // delayed wait, so every wait reaches the caller at once.
        maxRetries: 0,
        maxWait: 0,
        store: false,
      },
      internalErrors: {
        // maxRetries 0 means one attempt only and waitTime 0 means no sleep, so an internal error never repeats a write.
        maxRetries: 0,
        waitTime: 0,
      },
    }),
  ]
}

/** Build the real library client for one registration, importing the stored session when one is given. */
export async function openClient(registration: TelegramRegistration, session?: string): Promise<LibraryClient> {
  const options = {
    apiId: registration.id,
    apiHash: registration.hash,
    storage: new MemoryStorage(),
    crypto: new NodeCryptoProvider(),
    platform,
    transport: Tcp,
    logLevel: 0,
    network: { middlewares: requestMiddlewares() },
  }
  if (session === undefined) {
    // A sign-in client receives raw server updates, has no updates manager and never starts an updates loop.
    const base = new BaseTelegramClient({ ...options, updates: false })
    return new TelegramClient({ client: base, disableUpdates: true })
  }
  const client = new TelegramClient({ ...options, disableUpdates: false })
  await client.importSession(session)
  return client
}
