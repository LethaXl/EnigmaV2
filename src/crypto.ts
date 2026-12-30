import { decryptMessages as decryptLegacy, decryptText as decryptLegacyItem } from './legacyCrypto';

// v3 wire format: standard padded Base64 of the entire binary sequence below.
// Byte offsets (zero-based, end exclusive):
//   [0,6)    ASCII "ENIGMA" (45 4E 49 47 4D 41 hex)
//   [6,7)    binary version 0x03
//   [7,23)   salt
//   [23,35)  IV
//   [35,N-16) ciphertext
//   [N-16,N) GCM authentication tag
// Read-only v2: v2:Base64(salt):Base64(iv):Base64(ciphertext || tag).
// UTF-8 passphrase -> PBKDF2-SHA-256 (600,000 iterations, fresh 16-byte salt)
// -> AES-256-GCM over UTF-8 text (fresh 12-byte IV, appended 128-bit tag, no AAD).
// Both versions use the same fixed parameters.
const iterations = 600_000;
const saltSize = 16;
const ivSize = 12;
const tagBits = 128;
const encoder = new TextEncoder();
const magic = encoder.encode('ENIGMA');
const version = 3;
const saltOffset = magic.length + 1;
const ivOffset = saltOffset + saltSize;
const payloadOffset = ivOffset + ivSize;
// Six magic bytes occupy exactly eight Base64 digits independent of the version.
const binaryMarker = base64(magic);
// A legacy IV is exactly 16 Base64 digits before a colon. It may happen to
// start with the magic bytes, but cannot be a complete binary envelope.
const binaryStart = new RegExp(binaryMarker + '(?![A-Za-z0-9+/]{8}:)');
const batchPlus = new RegExp('([A-Za-z0-9+/=]{22})\\+(?=' + binaryMarker + '|v\\d+:|[A-Za-z0-9+/]{16}:)', 'g');
const invalid = 'Invalid ciphertext format.';
const unsupported = 'Unsupported encryption version.';
const unauthenticated = 'Incorrect secret key or modified ciphertext.';
export const encryptionKeyLimit = 256;
export const keyTooLong = `Encryption allows up to ${encryptionKeyLimit} Unicode code points.`;

export class CryptoError extends Error {}

export function errorMessage(error: unknown) {
  return error instanceof CryptoError ? error.message : 'Unable to process this message.';
}

function webCrypto() {
  const api = globalThis.crypto;
  if (!api?.subtle || !api.getRandomValues) {
    throw new CryptoError('Web Crypto is unavailable. Use HTTPS or localhost in a supported browser.');
  }
  return api;
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

function decodeBase64(value: string) {
  if (!value || /[^A-Za-z0-9+/=]/.test(value)) throw new CryptoError(invalid);
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new CryptoError(invalid);
  }
  if (btoa(binary) !== value) throw new CryptoError(invalid);
  // Avoid a temporary array of individual characters for long pasted messages.
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function generateKey() {
  return base64(webCrypto().getRandomValues(new Uint8Array(24)));
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt') {
  if (!passphrase.length) throw new CryptoError('Enter a secret key.');
  const { subtle } = webCrypto();
  const material = await subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations, salt },
    material, { name: 'AES-GCM', length: 256 }, false, [usage],
  );
}

export async function encryptText(text: string, passphrase: string) {
  if (!text.length) throw new CryptoError('Enter a message to encrypt.');
  // Count code points, not UTF-16 units. Stop before allocating or deriving
  // anything for an oversized key. Historical decryption has no length limit.
  let count = 0;
  for (const point of passphrase) {
    if (++count > encryptionKeyLimit) throw new CryptoError(keyTooLong);
    if (/[\uD800-\uDFFF]/u.test(point)) throw new CryptoError('The secret key contains invalid Unicode.');
  }
  if (!count) throw new CryptoError('Enter a secret key.');
  // TextEncoder would silently replace an unpaired surrogate with U+FFFD.
  if (/[\uD800-\uDFFF]/u.test(text)) throw new CryptoError('The message contains invalid Unicode.');
  const api = webCrypto();
  const salt = api.getRandomValues(new Uint8Array(saltSize));
  const iv = api.getRandomValues(new Uint8Array(ivSize));
  const key = await deriveKey(passphrase, salt, 'encrypt');
  const encrypted = await api.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: tagBits }, key, encoder.encode(text),
  );
  const envelope = new Uint8Array(payloadOffset + encrypted.byteLength);
  envelope.set(magic);
  envelope[magic.length] = version;
  envelope.set(salt, saltOffset);
  envelope.set(iv, ivOffset);
  envelope.set(new Uint8Array(encrypted), payloadOffset);
  return base64(envelope);
}

function decryptEnvelope(value: string, passphrase: string) {
  const bytes = decodeBase64(value);
  if (bytes.length < saltOffset || !magic.every((byte, i) => bytes[i] === byte)) {
    throw new CryptoError(invalid);
  }
  if (bytes[magic.length] !== version) throw new CryptoError(unsupported);
  if (bytes.length < payloadOffset + tagBits / 8) throw new CryptoError(invalid);
  return decryptPayload(bytes.subarray(saltOffset, ivOffset), bytes.subarray(ivOffset, payloadOffset),
    bytes.subarray(payloadOffset), passphrase);
}

async function decryptPayload(
  salt: Uint8Array<ArrayBuffer>, iv: Uint8Array<ArrayBuffer>,
  payload: Uint8Array<ArrayBuffer>, passphrase: string,
) {
  if (salt.length !== saltSize || iv.length !== ivSize || payload.length < tagBits / 8) {
    throw new CryptoError(invalid);
  }
  const key = await deriveKey(passphrase, salt, 'decrypt');
  try {
    const bytes = await webCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv, tagLength: tagBits }, key, payload,
    );
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  } catch {
    throw new CryptoError(unauthenticated);
  }
}

function hasMarker(value: string) {
  return binaryStart.test(value) || /(?:^|[^A-Za-z0-9+/])v\d+:/.test(value);
}

// Only tokenize batches containing a version marker. In particular, a JSON-like
// prefix alone does not imply JSON: the original UI also accepted pasted prose.
function versionedBatch(input: string): unknown[] | null {
  // A compact binary batch can itself consist entirely of Base64 characters.
  if (!input.includes('+' + binaryMarker) && /^[A-Za-z0-9+/=]+$/.test(input)) return [input];
  if (!binaryStart.test(input) && !/v\d+:|\\u/.test(input)) return null;
  if (input.startsWith('[') || input.startsWith('{') || input.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(input);
      // Inspect decoded strings too, since a JSON escape can hide a version prefix.
      if (!hasMarker(JSON.stringify(parsed))) return null;
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // A broken JSON wrapper can obscure a version marker with escape sequences.
      const decoded = input.replace(/\\u([\da-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      if (hasMarker(input) || hasMarker(decoded)) throw new CryptoError(invalid);
      return null;
    }
  }
  // A '+' is also a Base64 digit. Only separate it after a full authentication
  // tag and before a new envelope, never inside an IV ending in "+v2".
  const separated = input.replace(batchPlus, '$1 ');
  if (!hasMarker(separated)) return null;
  const items = separated.split(/\s*[,;]\s*|\s+\+\s+|\s+/);
  if (items.some(item => !item || item === '+')) throw new CryptoError(invalid);
  return items;
}

async function decryptItem(item: unknown, passphrase: string) {
  if (typeof item === 'string') {
    const value = item.trim();
    if (!value.includes(':') || (value.startsWith(binaryMarker) && value.indexOf(':') !== 16)) {
      return decryptEnvelope(value, passphrase);
    }
    const parts = value.split(':', 5);
    if (parts[0] === 'v2') {
      if (parts.length !== 4 || parts[1].length !== 24 || parts[2].length !== 16) throw new CryptoError(invalid);
      return decryptPayload(decodeBase64(parts[1]), decodeBase64(parts[2]), decodeBase64(parts[3]), passphrase);
    }
    // A 12-byte legacy IV can itself encode to 'v' followed by 15 digits.
    if (/^v\d+$/.test(parts[0]) && !(parts.length === 2 && parts[0].length === 16)) {
      throw new CryptoError(unsupported);
    }
    if (parts.length !== 2) throw new CryptoError(invalid);
    return decryptLegacyItem(item, passphrase);
  }
  // In a versioned batch only an unambiguous legacy byte-array pair may
  // enter the legacy decoder. Never ignore a conflicting modern envelope.
  if (item && typeof item === 'object' && 'iv' in item && 'encrypted' in item &&
      isByteArray(item.iv) && isByteArray(item.encrypted) && !hasMarker(JSON.stringify(item))) {
    return decryptLegacyItem({ iv: item.iv, encrypted: item.encrypted }, passphrase);
  }
  throw new CryptoError(invalid);
}

function isByteArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
}

export async function decryptMessages(text: string, passphrase: string, signal?: AbortSignal) {
  const input = text.trim();
  if (!input) throw new CryptoError('Enter encrypted text to decrypt.');
  webCrypto();
  const items = versionedBatch(input);
  try {
    if (!items) return await decryptLegacy(text, passphrase, signal);
    const results: string[] = [];
    for (const item of items) {
      signal?.throwIfAborted();
      results.push(await decryptItem(item, passphrase));
    }
    return results.join('\n');
  } catch (error) {
    // Translate errors only. Never retry a failed versioned message as legacy.
    signal?.throwIfAborted();
    if (error instanceof CryptoError) throw error;
    if (error instanceof DOMException && ['OperationError', 'DataError'].includes(error.name)) {
      throw new CryptoError(unauthenticated);
    }
    throw new CryptoError(invalid);
  }
}
