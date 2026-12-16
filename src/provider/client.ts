/**
 * The one place the bundled Telegram client is constructed and wired.
 *
 * The client uses memory storage because OpenCode stores the session; Node crypto and TCP need no WASM, native addon or
 * extra package. Ordinary calls are never retried and never sleep through a flood wait: the middlewares allow one attempt
 * and no flood sleep, so every wait reaches the caller. The library's file upload and download calls override that per
 * call with unlimited retries and flood sleeps; the adapter bounds each file upload and each download with a separate
 * FILE_DEADLINE_MS abort signal. The send call that follows uploads is not bounded by that deadline and only follows the
 * caller's own signal, so a deadline never reports a write unreached after it has been sent; a caller abort during the
 * send can still answer stopped. Ordinary calls have no deadline beyond the caller's signal.
 */
import { TelegramClient } from "@mtcute/core/client.js"
import {
  IntermediatePacketCodec,
  MemoryStorage,
  networkMiddlewares,
  type ICorePlatform,
  type TelegramTransport,
} from "@mtcute/core"
import { connectTcp } from "@fuman/node"
import { NodeCryptoProvider } from "./crypto.ts"
import type { TelegramRegistration } from "./sign-in.ts"

/** The structural client the adapter, connections and sign-in code call; tests cast stubs to this type. */
export type LibraryClient = TelegramClient

/** A factory that opens one Telegram client for one registration and optional stored session. */
export type ClientOpener = (
  registration: TelegramRegistration,
  session?: string,
  alias?: string,
) => LibraryClient | Promise<LibraryClient>

/** The library logs nothing, whatever its code wants to report. */
export const platform: ICorePlatform = {
  beforeExit: () => () => undefined,
  log: () => undefined,
  getDefaultLogLevel: () => 0,
  getDeviceModel: () => "OpenCode Telegram plugin",
}

/** TCP transport using Node sockets, with no-delay and keep-alive set on every connection. */
export const Tcp: TelegramTransport = {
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

function middlewares() {
  return networkMiddlewares.basic({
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
  })
}

/** Build the real library client for one registration, importing the stored session when one is given. */
export async function openClient(registration: TelegramRegistration, session?: string): Promise<LibraryClient> {
  const client = new TelegramClient({
    apiId: registration.id,
    apiHash: registration.hash,
    storage: new MemoryStorage(),
    crypto: new NodeCryptoProvider(),
    platform,
    transport: Tcp,
    logLevel: 0,
    // A sign-in client is opened without a stored session; it must never run the updates loop.
    disableUpdates: session === undefined,
    network: { middlewares: middlewares() },
  })
  if (session !== undefined) await client.importSession(session)
  return client
}
