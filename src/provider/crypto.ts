/**
 * The cryptographic provider the bundled Telegram client runs on.
 *
 * Every operation uses Node's own crypto module, so the bundle needs no WASM and no native addon. AES-IGE is built from
 * AES-ECB without padding because Node has no IGE mode; every other mode is a Node primitive directly.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, randomFillSync } from "node:crypto"
import { gunzipSync, gzipSync, inflateSync } from "node:zlib"
import { BaseCryptoProvider, type IAesCtr, type ICryptoProvider, type IEncryptionScheme } from "@mtcute/core/utils.js"

function bytesOf(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer)
}

function xorBlock(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(16)
  for (let index = 0; index < 16; index += 1) out[index] = (left[index] ?? 0) ^ (right[index] ?? 0)
  return out
}

/** AES-IGE over a stream of whole 16-byte blocks, with a 32-byte initialisation vector. */
function ige(key: Uint8Array, iv: Uint8Array, data: Uint8Array, encrypt: boolean): Uint8Array {
  if (data.length % 16 !== 0) throw new RangeError("AES-IGE data must be a whole number of blocks")
  if (iv.length !== 32) throw new RangeError("AES-IGE needs a 32-byte initialisation vector")
  const cipher = encrypt ? createCipheriv("aes-256-ecb", key, null) : createDecipheriv("aes-256-ecb", key, null)
  cipher.setAutoPadding(false)
  let previousCipher: Uint8Array = iv.slice(0, 16)
  let previousPlain: Uint8Array = iv.slice(16, 32)
  const out = new Uint8Array(data.length)
  for (let offset = 0; offset < data.length; offset += 16) {
    const block = data.subarray(offset, offset + 16)
    if (encrypt) {
      const transformed = new Uint8Array(cipher.update(xorBlock(block, previousCipher)))
      const cipherBlock = xorBlock(transformed, previousPlain)
      out.set(cipherBlock, offset)
      previousCipher = cipherBlock
      previousPlain = block
    } else {
      const transformed = new Uint8Array(cipher.update(xorBlock(block, previousPlain)))
      const plainBlock = xorBlock(transformed, previousCipher)
      out.set(plainBlock, offset)
      previousCipher = block
      previousPlain = plainBlock
    }
  }
  cipher.final()
  return out
}

/** Node's crypto module as the Telegram client's crypto provider. */
export class NodeCryptoProvider extends BaseCryptoProvider implements ICryptoProvider {
  sha1(data: Uint8Array): Uint8Array {
    return bytesOf(createHash("sha1").update(data).digest())
  }

  sha256(data: Uint8Array): Uint8Array {
    return bytesOf(createHash("sha256").update(data).digest())
  }

  pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number, keylen = 64, algo = "sha512"): Uint8Array {
    return bytesOf(pbkdf2Sync(password, salt, iterations, keylen, algo))
  }

  hmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array {
    return bytesOf(createHmac("sha256", key).update(data).digest())
  }

  createAesCtr(key: Uint8Array, iv: Uint8Array, encrypt: boolean): IAesCtr {
    const cipher = encrypt ? createCipheriv("aes-256-ctr", key, iv) : createDecipheriv("aes-256-ctr", key, iv)
    return {
      process(data: Uint8Array): Uint8Array {
        return bytesOf(cipher.update(data))
      },
      close(): void {
        cipher.final()
      },
    }
  }

  createAesIge(key: Uint8Array, iv: Uint8Array): IEncryptionScheme {
    return {
      encrypt: (data: Uint8Array): Uint8Array => ige(key, iv, data, true),
      decrypt: (data: Uint8Array): Uint8Array => ige(key, iv, data, false),
    }
  }

  gzip(data: Uint8Array, maxSize: number): Uint8Array | null {
    try {
      return bytesOf(gzipSync(data, { maxOutputLength: maxSize }))
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") {
        return null
      }
      throw error
    }
  }

  gunzip(data: Uint8Array): Uint8Array {
    return bytesOf(gunzipSync(data))
  }

  inflate(data: Uint8Array, maxSize: number): Uint8Array {
    return bytesOf(inflateSync(data, { maxOutputLength: maxSize }))
  }

  randomFill(buf: Uint8Array): void {
    randomFillSync(buf)
  }
}

/** A fresh crypto provider for one Telegram client. */
export function createCrypto(): NodeCryptoProvider {
  return new NodeCryptoProvider()
}

/** Another name for {@link createCrypto}, for callers that name a provider rather than crypto. */
export function createCryptoProvider(): NodeCryptoProvider {
  return new NodeCryptoProvider()
}

/** The AES-IGE routine, exposed for its unit tests. */
export const aesIge = ige
