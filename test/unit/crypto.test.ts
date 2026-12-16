import assert from "node:assert/strict"
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto"
import { test } from "node:test"
import { deflateSync } from "node:zlib"
import { NodeCryptoProvider, aesIge, createCrypto, createCryptoProvider } from "../../src/provider/crypto.ts"

test("crypto hashes, hmac and pbkdf2 match Node's own primitives", () => {
  const provider = new NodeCryptoProvider()
  const data = new Uint8Array([1, 2, 3, 4, 5])
  const salt = new Uint8Array([9, 8, 7])
  const key = new Uint8Array([5, 4, 3, 2, 1])
  assert.deepEqual(provider.sha1(data), new Uint8Array(createHash("sha1").update(data).digest()))
  assert.deepEqual(provider.sha256(data), new Uint8Array(createHash("sha256").update(data).digest()))
  assert.deepEqual(provider.hmacSha256(data, key), new Uint8Array(createHmac("sha256", key).update(data).digest()))
  assert.deepEqual(provider.pbkdf2(data, salt, 10), new Uint8Array(pbkdf2Sync(data, salt, 10, 64, "sha512")))
  assert.deepEqual(provider.pbkdf2(data, salt, 5, 16, "sha256"), new Uint8Array(pbkdf2Sync(data, salt, 5, 16, "sha256")))
  const filled = new Uint8Array(32)
  provider.randomFill(filled)
  assert.equal(filled.length, 32)
  assert.equal(provider.randomBytes(12).length, 12)
  assert.equal(createCrypto() instanceof NodeCryptoProvider, true)
  assert.equal(createCryptoProvider() instanceof NodeCryptoProvider, true)
})

test("AES-CTR processes chunks as one stream and decrypts in reverse", () => {
  const provider = new NodeCryptoProvider()
  const key = new Uint8Array(32).fill(7)
  const iv = new Uint8Array(16).fill(3)
  const plain = new Uint8Array(100).map((_, index) => index)
  const one = provider.createAesCtr(key, iv, true)
  const whole = one.process(plain)
  one.close?.()
  const chunked = provider.createAesCtr(key, iv, true)
  const first = chunked.process(plain.subarray(0, 37))
  const second = chunked.process(plain.subarray(37))
  chunked.close?.()
  assert.deepEqual(new Uint8Array([...first, ...second]), whole)
  const decryptor = provider.createAesCtr(key, iv, false)
  assert.deepEqual(decryptor.process(whole), plain)
})

test("AES-IGE follows the standard chain and round trips", () => {
  const key = new Uint8Array(32).map((_, index) => (index * 3) & 255)
  const iv = new Uint8Array(32).map((_, index) => (index * 5 + 1) & 255)
  const plain = new Uint8Array(64).map((_, index) => (index * 7 + 11) & 255)
  const encrypted = aesIge(key, iv, plain, true)
  assert.deepEqual(aesIge(key, iv, encrypted, false), plain)

  const cipher = createCipheriv("aes-256-ecb", key, null)
  cipher.setAutoPadding(false)
  const expected = new Uint8Array(64)
  let cPrev = iv.subarray(0, 16)
  let pPrev = iv.subarray(16, 32)
  for (let offset = 0; offset < 64; offset += 16) {
    const block = plain.subarray(offset, offset + 16)
    const input = new Uint8Array(16)
    for (let index = 0; index < 16; index += 1) input[index] = (block[index] ?? 0) ^ (cPrev[index] ?? 0)
    const transformed = new Uint8Array(cipher.update(input))
    const out = new Uint8Array(16)
    for (let index = 0; index < 16; index += 1) out[index] = (transformed[index] ?? 0) ^ (pPrev[index] ?? 0)
    expected.set(out, offset)
    cPrev = out
    pPrev = block
  }
  cipher.final()
  assert.deepEqual(encrypted, expected)
  const provider = new NodeCryptoProvider()
  const scheme = provider.createAesIge(key, iv)
  assert.deepEqual(scheme.encrypt(plain), expected)
  assert.deepEqual(scheme.decrypt(expected), plain)
  assert.throws(() => aesIge(key, iv, new Uint8Array(3), true))
  const decipher = createDecipheriv("aes-256-ecb", key, null)
  decipher.setAutoPadding(false)
  assert.ok(decipher.update(expected.subarray(0, 16)).length === 16)
  decipher.final()
})

test("gzip, gunzip and inflate exchange bytes and refuse an oversized compression", () => {
  const provider = new NodeCryptoProvider()
  const data = new TextEncoder().encode("the same line ".repeat(100))
  const compressed = provider.gzip(data, data.length)
  assert.ok(compressed !== null)
  assert.equal(data.length > (compressed?.length ?? data.length), true)
  assert.deepEqual(provider.gunzip(compressed as Uint8Array), data)
  assert.equal(provider.gzip(data, 1), null)
  const zlib = new Uint8Array(deflateSync(data))
  assert.deepEqual(provider.inflate(zlib, data.length), data)
  assert.throws(() => provider.inflate(zlib, 1))
})
