import assert from "node:assert/strict"
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto"
import { test } from "node:test"
import { deflateSync } from "node:zlib"
import { NodeCryptoProvider, aesIge, createCrypto } from "../../src/provider/crypto.ts"

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

function toHex(data: Uint8Array): string {
  return [...data].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const IGE_VECTORS = [
  {
    key: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    iv: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    plain: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    cipher: "e28112a53e5c89c7b1ea8071c133699fd4e86b26c4bac9fc5af1ab8ce27a44a4",
  },
  {
    key: "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f",
    iv: "00000000000000000000000000000000ffffffffffffffffffffffffffffffff",
    plain: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    cipher: "9e4e85bf6f73e56ab787ed707865f29a3d73775005231116a07866e7657b5f8e6b3bc96d62968cf11bd437a66eab3bd6",
  },
  {
    key: "a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5",
    iv: "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
    plain: "deadbeefcafebabe0123456789abcdef",
    cipher: "3a6e1e8777f6a5f1a2744ed0a88bcbd4",
  },
] as const

test("crypto hashes and PBKDF2 match public known-answer vectors and Node's primitives", () => {
  const provider = new NodeCryptoProvider()
  const abc = new TextEncoder().encode("abc")
  const sha1Expected = "a9993e364706816aba3e25717850c26c9cd0d89d"
  const sha256Expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  assert.equal(toHex(provider.sha1(abc)), sha1Expected)
  assert.equal(toHex(provider.sha256(abc)), sha256Expected)
  assert.equal(createHash("sha1").update(abc).digest("hex"), sha1Expected)
  assert.equal(createHash("sha256").update(abc).digest("hex"), sha256Expected)

  const password = new TextEncoder().encode("password")
  const salt = new TextEncoder().encode("salt")
  const rfc6070One = "0c60c80f961f0e71f3a9b524af6012062fe037a6"
  const rfc6070Two = "ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957"
  assert.equal(toHex(provider.pbkdf2(password, salt, 1, 20, "sha1")), rfc6070One)
  assert.equal(toHex(provider.pbkdf2(password, salt, 2, 20, "sha1")), rfc6070Two)
  assert.equal(pbkdf2Sync("password", "salt", 1, 20, "sha1").toString("hex"), rfc6070One)
  assert.equal(pbkdf2Sync("password", "salt", 2, 20, "sha1").toString("hex"), rfc6070Two)
  assert.equal(provider.pbkdf2(new Uint8Array([1, 2]), new Uint8Array([3]), 5, 16, "sha256").length, 16)
  assert.equal(provider.hmacSha256(new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])).length, 32)
  const filled = new Uint8Array(32)
  provider.randomFill(filled)
  assert.equal(filled.length, 32)
  assert.equal(provider.randomBytes(12).length, 12)
  assert.equal(createCrypto() instanceof NodeCryptoProvider, true)
})

test("AES-IGE matches three fixed known-answer vectors in both directions", () => {
  const provider = new NodeCryptoProvider()
  for (const vector of IGE_VECTORS) {
    const key = fromHex(vector.key)
    const iv = fromHex(vector.iv)
    const plain = fromHex(vector.plain)
    const cipher = fromHex(vector.cipher)
    assert.deepEqual(aesIge(key, iv, plain, true), cipher, vector.key)
    assert.deepEqual(aesIge(key, iv, cipher, false), plain, vector.key)
    const scheme = provider.createAesIge(key, iv)
    assert.deepEqual(scheme.encrypt(plain), cipher, vector.key)
    assert.deepEqual(scheme.decrypt(cipher), plain, vector.key)
  }
})

test("AES-IGE and AES-CTR round trip 50 random inputs", () => {
  const provider = new NodeCryptoProvider()
  for (let index = 0; index < 50; index += 1) {
    const key = new Uint8Array(randomBytes(32))
    const igeIv = new Uint8Array(randomBytes(32))
    const plain = new Uint8Array(randomBytes(16 * (1 + (index % 8))))
    const encrypted = aesIge(key, igeIv, plain, true)
    assert.deepEqual(aesIge(key, igeIv, encrypted, false), plain)
    assert.notDeepEqual(encrypted, plain)

    const ctrIv = new Uint8Array(randomBytes(16))
    const data = new Uint8Array(randomBytes(1 + ((index * 37) % 300)))
    const one = provider.createAesCtr(key, ctrIv, true)
    const cut = index % (data.length + 1)
    const chunks = [one.process(data.subarray(0, cut)), one.process(data.subarray(cut))]
    one.close?.()
    const streamed = concat(chunks)
    const decryptor = provider.createAesCtr(key, ctrIv, false)
    assert.deepEqual(decryptor.process(streamed), data)
    decryptor.close?.()
  }
})

test("AES-IGE refuses data that is not a whole number of 16-byte blocks", () => {
  const key = new Uint8Array(32)
  const iv = new Uint8Array(32)
  for (const length of [1, 15, 17, 31]) {
    const data = new Uint8Array(length)
    assert.throws(() => aesIge(key, iv, data, true), RangeError)
    assert.throws(() => aesIge(key, iv, data, false), RangeError)
  }
})

test("gzip, gunzip and inflate round trip and refuse an oversized output", () => {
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
