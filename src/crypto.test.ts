import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import fixtures from './legacy.fixtures.json';
import { decryptMessages, encryptText, generateKey, errorMessage } from './crypto';
import * as legacy from './legacyCrypto';

const [first, second] = fixtures;
// Synthetic messages captured from the v2 writer before the binary migration.
const v2Unicode = 'v2:vc/+kfi//hqh+sZOKG3AHg==:TrzYA3y5rKPDgX8y:5w+ORlnhSoqQlB5Gcw1sKm0un0fGFewkGk40jQ==';
const v2Message = 'v2:3g8/gcHxpjKNm5FDbeOXLA==:5e8Aiknzu83H/giV:dUhV/dJYwJop7FgKAKylWgIe0sOXhg==';
const v2Plus = 'v2:luCwPUmHn/lPEK0NayNF4g==:AAAAAAAAAAAAA+v2:cWYsVxUS2RIfdw6UfvhZVJINO3w=';

it('interoperates with the fixed v2 parameters outside Web Crypto', async () => {
  const message = 'Hello 世界';
  const key = '  🔑 passphrase  ';
  const [version, ...fields] = v2Unicode.split(':');
  expect(await decryptMessages(v2Unicode, key)).toBe(message);
  expect(version).toBe('v2');
  expect(fields).toHaveLength(3);
  const [salt, iv, payload] = fields.map(value => Buffer.from(value, 'base64'));
  expect(salt).toHaveLength(16);
  expect(iv).toHaveLength(12);
  expect(payload).toHaveLength(Buffer.byteLength(message) + 16);
  const derived = pbkdf2Sync(key, salt, 600_000, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', derived, iv);
  decipher.setAuthTag(payload.subarray(-16));
  expect(Buffer.concat([decipher.update(payload.subarray(0, -16)), decipher.final()]).toString()).toBe(message);
});

it('preserves Unicode, whitespace and long keys without normalization or truncation', async () => {
  const key = '  ' + '🔑'.repeat(128) + 'e\u0301  ';
  const message = '\uFEFFこんにちは 🌊\n  line two ';
  const encoded = await encryptText(message, key);
  expect(await decryptMessages(encoded, key)).toBe(message);
  for (const changed of [key.trim(), key.normalize(), key + 'x']) {
    await expect(decryptMessages(encoded, changed)).rejects.toThrow(/Incorrect secret key/);
  }
});

it('uses a fresh salt and IV for each encryption', async () => {
  const a = Buffer.from(await encryptText('hello', 'abc'), 'base64');
  const b = Buffer.from(await encryptText('hello', 'abc'), 'base64');
  expect(a.subarray(7, 23)).not.toEqual(b.subarray(7, 23));
  expect(a.subarray(23, 35)).not.toEqual(b.subarray(23, 35));
  expect(a.subarray(35)).not.toEqual(b.subarray(35));
});

it('rejects missing inputs and empty modern keys', async () => {
  await expect(encryptText('', 'key')).rejects.toThrow(/message/);
  await expect(decryptMessages(' ', 'key')).rejects.toThrow(/encrypted text/);
  await expect(encryptText('hello', '')).rejects.toThrow(/Enter a secret key/);
  const encoded = await encryptText('hello', 'abc');
  await expect(decryptMessages(encoded, '')).rejects.toThrow(/Enter a secret key/);
});

it('distinguishes abc from abc0 and rejects incorrect keys', async () => {
  const encoded = await encryptText('hello', 'abc');
  for (const key of ['abc0', 'wrong']) {
    await expect(decryptMessages(encoded, key)).rejects.toThrow(/Incorrect secret key/);
  }
});

it('rejects tampering and does not retry an embedded legacy payload', async () => {
  const fields = v2Message.split(':');
  const bytes = Buffer.from(fields[3], 'base64');
  bytes[0] ^= 1;
  fields[3] = bytes.toString('base64');
  await expect(decryptMessages(fields.join(':'), first.key)).rejects.toThrow(/modified ciphertext/);
  const disguised = 'v2:' + fields[1] + ':' + first.ciphertext;
  for (const input of [disguised, JSON.stringify([first.object, disguised])]) {
    await expect(decryptMessages(input, first.key)).rejects.toThrow(/modified ciphertext/);
  }
});

it.each(['v2:', 'v2:short:bad:data', 'v2:!!!:' + first.ciphertext, 'v2::' + first.ciphertext,
  'v2:AAAAAAAAAAAAAAAAAAAAAA==:AA==:AA==', 'v2:a:b:c:d', 'broken', '[]', '{}', '[null]',
  '{"iv":[999],"encrypted":[]}', '["broken"'])('rejects malformed input %s', async input => {
  await expect(decryptMessages(input, first.key)).rejects.toThrow(/Invalid ciphertext format/);
});

// Expected results checked against main (b8df7d6), including App.js's catch
// after JSON parsing or object decryption fails. No Git checkout needed at runtime.
it('recovers an intact legacy pair from an incomplete JSON wrapper', async () => {
  expect(await decryptMessages('["' + first.ciphertext + '"', first.key)).toBe(first.text);
});

it('extracts long padded legacy ciphertext before decoding trailing clipboard text', async () => {
  const message = 'A'.repeat(32768) + 'X';
  const pair = await legacy.encryptText(message, first.key);
  expect(pair.endsWith('==')).toBe(true);
  for (const pasted of [
    pair, pair.replace(/=+$/, ''), pair + ' copied text', pair + 'xyz', pair + '=',
    pair + '\r\nEND', '[old] ' + pair, '{' + pair + '}', '"' + pair + '" forwarded',
    JSON.stringify({ message: pair }), JSON.stringify([pair]), pair + '\u200b',
  ]) {
    expect(await decryptMessages(pasted, first.key)).toBe(message);
  }
});

it('preserves long legacy batch order, labels and Base64 plus signs', async () => {
  const message = 'Long synthetic message. '.repeat(1600);
  const pair = await legacy.encryptText(message, first.key);
  for (const separator of ['\n', ' + ', '+', '|', ',', ';']) {
    const batch = '[archive] ' + pair + separator + second.ciphertext + ' (end)';
    expect(await decryptMessages(batch, first.key)).toBe(message + '\n' + second.text);
  }
});

it('never sends wrapped, escaped or unauthenticated v2 input to legacy extraction', async () => {
  const extract = vi.spyOn(legacy, 'decryptMessages');
  const v2 = 'v2:AAAAAAAAAAAAAAAAAAAAAA==:' + first.ciphertext;
  try {
    for (const pasted of ['["' + v2 + '"', '[old] ' + v2, JSON.stringify({ message: v2 })]) {
      await expect(decryptMessages(pasted, first.key)).rejects.toThrow(/Invalid ciphertext/);
    }
    for (const pasted of [v2, JSON.stringify(v2).replace('v2', '\\u00762')]) {
      await expect(decryptMessages(pasted, first.key)).rejects.toThrow(/modified ciphertext/);
    }
    expect(extract).not.toHaveBeenCalled();
  } finally {
    extract.mockRestore();
  }
});

it('rejects unsupported versions, including inside a batch', async () => {
  const unknown = 'v3:AAAAAAAAAAAAAAAAAAAAAA==:' + first.ciphertext;
  for (const input of [unknown, first.ciphertext + '\n' + unknown, JSON.stringify([unknown])]) {
    await expect(decryptMessages(input, first.key)).rejects.toThrow(/Unsupported encryption version/);
  }
});

it.each(fixtures)('automatically decrypts legacy "$text" with its original key', async fixture => {
  expect(await decryptMessages(fixture.ciphertext, fixture.key)).toBe(fixture.text);
  expect(await decryptMessages(JSON.stringify(fixture.object), fixture.key)).toBe(fixture.text);
});

it('reads ordered mixed JSON and plain batches', async () => {
  const modern = v2Message;
  const expected = [first.text, 'modern', second.text].join('\n');
  for (const input of [
    JSON.stringify([first.object, modern, second.ciphertext]),
    first.ciphertext + '\n' + modern + ' + ' + second.ciphertext,
    first.ciphertext + '+' + modern + '+' + second.ciphertext,
  ]) expect(await decryptMessages(input, first.key)).toBe(expected);
  expect(await decryptMessages(JSON.stringify(modern), first.key)).toBe('modern');
});

it('generates independent 192-bit keys using Web Crypto', async () => {
  const random = vi.spyOn(crypto, 'getRandomValues');
  try {
    const key = generateKey();
    expect(random).toHaveBeenCalledWith(expect.any(Uint8Array));
    expect(atob(key)).toHaveLength(24);
    expect(generateKey()).not.toBe(key);
    expect(await decryptMessages(await encryptText('generated', key), key)).toBe('generated');
  } finally {
    random.mockRestore();
  }
});

it('handles unavailable Web Crypto without exposing internal errors', async () => {
  vi.stubGlobal('crypto', undefined);
  try {
    expect(generateKey).toThrow(/Web Crypto is unavailable/);
    await expect(encryptText('hello', 'abc')).rejects.toThrow(/Web Crypto is unavailable/);
    await expect(decryptMessages(first.ciphertext, first.key)).rejects.toThrow(/Web Crypto is unavailable/);
    expect(errorMessage(new Error('sensitive'))).not.toContain('sensitive');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps a Base64 plus sign inside an IV ending in +v2', async () => {
  const message = v2Plus;
  expect(message).toContain(':AAAAAAAAAAAAA+v2:');
  expect(await decryptMessages(message + '+' + first.ciphertext, first.key)).toBe('plus\n' + first.text);
});

it('preserves labeled legacy batches without extracting modern payloads', async () => {
  const labeled = 'First: ' + first.ciphertext + '\nSecond: ' + second.ciphertext;
  expect(await decryptMessages(labeled, first.key)).toBe(first.text + '\n' + second.text);
  await expect(decryptMessages('v2:bad ' + first.ciphertext, first.key)).rejects.toThrow(/Invalid ciphertext/);
});

it('reads punctuation-wrapped legacy messages and pipe-delimited batches', async () => {
  expect(await decryptMessages('(' + first.ciphertext + ')', first.key)).toBe(first.text);
  expect(await decryptMessages('Message ' + first.ciphertext, first.key)).toBe(first.text);
  const batch = first.ciphertext + '|' + second.ciphertext;
  expect(await decryptMessages(batch, first.key)).toBe(first.text + '\n' + second.text);
});

it('leaves legacy Base64 whitespace, padding and plus signs to the original decoder', async () => {
  const [iv, payload] = second.ciphertext.split(':');
  const spaced = iv + ' : ' + payload.slice(0, 8) + '\r\n' + payload.slice(8);
  const padded = fixtures[2];
  const unpadded = padded.ciphertext.replace(/=+$/, '');
  expect(unpadded).not.toBe(padded.ciphertext);
  expect(await decryptMessages(unpadded, padded.key)).toBe(padded.text);
  expect(await decryptMessages(spaced, second.key)).toBe(second.text);
  expect(await decryptMessages(JSON.stringify(spaced), second.key)).toBe(second.text);
  const batch = JSON.stringify([first.ciphertext, spaced, first.object]);
  expect(await decryptMessages(batch, first.key)).toBe([first.text, second.text, first.text].join('\n'));
});

it('accepts padded legacy IVs and the original zero-padded key semantics', async () => {
  const iv = Uint8Array.from({ length: 16 }, (_, index) => index);
  const material = new TextEncoder().encode('abc'.padEnd(32, '0'));
  const key = await crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('sample'));
  const pair = Buffer.from(iv).toString('base64') + ':' + Buffer.from(encrypted).toString('base64');
  const object = { iv: [...iv], encrypted: [...new Uint8Array(encrypted)] };
  expect(await decryptMessages(pair, 'abc0')).toBe('sample');
  expect(await decryptMessages(JSON.stringify([object, pair]), 'abc')).toBe('sample\nsample');
});

it('does not apply legacy extraction or forgiving Base64 rules to v2', async () => {
  const salt = 'AAAAAAAAAAAAAAAAAAAAAA==';
  for (const text of [
    'v2:' + salt.slice(0, -2) + ':' + first.ciphertext,
    'v2:' + salt + ':(' + first.ciphertext + ')',
    '(v2:' + salt + ':' + first.ciphertext + ')',
    JSON.stringify('v2:' + salt + ': ' + first.ciphertext),
  ]) await expect(decryptMessages(text, first.key)).rejects.toThrow(/Invalid ciphertext format/);
});

it('writes a single canonical Base64 envelope interoperable with Node AES-256-GCM', async () => {
  const message = 'Hello 世界 🌎';
  const key = '  🔑 passphrase  ';
  const encoded = await encryptText(message, key);
  expect(encoded).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  const bytes = Buffer.from(encoded, 'base64');
  expect(bytes.toString('base64')).toBe(encoded);
  expect(bytes.subarray(0, 6).toString()).toBe('ENIGMA');
  expect(bytes[6]).toBe(3);
  expect(bytes.length).toBe(35 + Buffer.byteLength(message) + 16);
  const derived = pbkdf2Sync(key, bytes.subarray(7, 23), 600_000, 32, 'sha256');
  const reader = createDecipheriv('aes-256-gcm', derived, bytes.subarray(23, 35));
  reader.setAuthTag(bytes.subarray(-16));
  expect(Buffer.concat([reader.update(bytes.subarray(35, -16)), reader.final()]).toString()).toBe(message);
  expect(await decryptMessages(encoded, key)).toBe(message);
});

it('round-trips long Unicode messages over multiple Base64 conversion chunks', async () => {
  const text = 'こんにちは 🔐\n'.repeat(2000);
  const encoded = await encryptText(text, '长密码');
  expect(await decryptMessages(encoded, '长密码')).toBe(text);
});

it('rejects binary messages with wrong keys or changed salt, IV, ciphertext or tag', async () => {
  const encoded = await encryptText('sample', first.key);
  const extract = vi.spyOn(legacy, 'decryptMessages');
  try {
    await expect(decryptMessages(encoded, 'wrong')).rejects.toThrow(/Incorrect secret key/);
    for (const offset of [7, 23, 35, -1]) {
      const bytes = Buffer.from(encoded, 'base64');
      bytes[offset < 0 ? bytes.length - 1 : offset] ^= 1;
      await expect(decryptMessages(bytes.toString('base64'), first.key)).rejects.toThrow(/modified ciphertext/);
    }
    expect(extract).not.toHaveBeenCalled();
  } finally {
    extract.mockRestore();
  }
});

it('rejects truncated and noncanonical binary envelopes without legacy extraction', async () => {
  const encoded = await encryptText('a', first.key);
  const bytes = Buffer.from(encoded, 'base64');
  const extract = vi.spyOn(legacy, 'decryptMessages');
  try {
    for (const size of [1, 5, 6, 7, 22, 34, 35, 50]) {
      await expect(decryptMessages(bytes.subarray(0, size).toString('base64'), first.key))
        .rejects.toThrow(/Invalid ciphertext format/);
    }
    const badMagic = Buffer.from(bytes);
    badMagic[0] ^= 1;
    for (const invalid of [badMagic.toString('base64'), encoded.slice(0, -1), encoded + '!', encoded + '! ' + first.ciphertext,
      JSON.stringify([encoded + '!', first.ciphertext]), '["' + encoded + '"']) {
      await expect(decryptMessages(invalid, first.key)).rejects.toThrow(/Invalid ciphertext format/);
    }
    expect(extract).not.toHaveBeenCalled();
  } finally {
    extract.mockRestore();
  }
});

it('distinguishes a legacy IV starting with ENIGMA from a binary envelope', async () => {
  const random = vi.spyOn(crypto, 'getRandomValues');
  let pair: string;
  try {
    random.mockReturnValueOnce(new TextEncoder().encode('ENIGMA123456'));
    pair = await legacy.encryptText('historical', first.key);
  } finally {
    random.mockRestore();
  }
  expect(await decryptMessages(pair, first.key)).toBe('historical');
  expect(await decryptMessages(pair + '\n' + v2Message, first.key)).toBe('historical\nmodern');
});

it('rejects unknown binary versions without falling back to legacy decryption', async () => {
  const bytes = Buffer.from(await encryptText('sample', first.key), 'base64');
  bytes[6] = 255;
  const future = bytes.toString('base64');
  const extract = vi.spyOn(legacy, 'decryptMessages');
  try {
    for (const input of [future, JSON.stringify([future, first.object]), future + '\n' + first.ciphertext]) {
      await expect(decryptMessages(input, first.key)).rejects.toThrow(/Unsupported encryption version/);
    }
    expect(extract).not.toHaveBeenCalled();
  } finally {
    extract.mockRestore();
  }
});

it('decrypts all three formats in order in JSON, newline and compact batches', async () => {
  const binary = await encryptText('binary', first.key);
  const messages = [first.ciphertext, binary, v2Message, binary, second.ciphertext];
  const expected = [first.text, 'binary', 'modern', 'binary', second.text].join('\n');
  expect(await decryptMessages(JSON.stringify(binary), first.key)).toBe('binary');
  for (const batch of [
    JSON.stringify([first.object, ...messages.slice(1)]), messages.join('\n'), messages.join('+'),
  ]) expect(await decryptMessages(batch, first.key)).toBe(expected);
});

it.each([255, 256])('accepts %i Unicode code points without altering the key', async length => {
  const key = ' ' + '🔑'.repeat(length - 5) + 'e\u0301! ';
  expect(Array.from(key)).toHaveLength(length);
  const message = await encryptText('boundary', key);
  expect(await decryptMessages(message, key)).toBe('boundary');
});

it('rejects 257 code points before requesting randomness or performing the KDF', async () => {
  const random = vi.spyOn(crypto, 'getRandomValues');
  try {
    for (const key of ['x'.repeat(257), '🔑'.repeat(257), 'x'.repeat(255) + 'e\u0301']) {
      await expect(encryptText('sample', key)).rejects.toThrow(/256 Unicode code points/);
    }
    expect(random).not.toHaveBeenCalled();
  } finally {
    random.mockRestore();
  }
});

it('still reads pre-limit binary and v2 ciphertext with the full 257-code-point key', async () => {
  // Synthetic fixture captured with the pre-Phase 5 writer.
  const encoded = 'RU5JR01BAyLOqN6GsjtnyM99VB3TSD++/pkKXrko3VnUXNIG/Eqk+OuIdJ8Zc8n0zbp/Hn7VsatLlW+UR6cfiQY=';
  const bytes = Buffer.from(encoded, 'base64');
  const v2 = ['v2', ...[bytes.subarray(7, 23), bytes.subarray(23, 35), bytes.subarray(35)]
    .map(field => field.toString('base64'))].join(':');
  const key = '🔑'.repeat(257);
  expect(await decryptMessages(encoded, key)).toBe('Before Phase 5');
  expect(await decryptMessages(v2, key)).toBe('Before Phase 5');
  await expect(decryptMessages(encoded, '🔑'.repeat(256))).rejects.toThrow(/Incorrect secret key/);
});

it('rejects ill-formed Unicode rather than replacing it during encryption', async () => {
  await expect(encryptText('text', 'key\ud800')).rejects.toThrow(/invalid Unicode/);
  await expect(encryptText('message\udfff', 'key')).rejects.toThrow(/invalid Unicode/);
});

it('distinguishes a compact binary batch from a single Base64 item', async () => {
  const message = await encryptText('one', first.key);
  expect(await decryptMessages(message + '+' + message, first.key)).toBe('one\none');
  for (const suffix of [' +', ',', ';', ',,' + v2Message]) {
    await expect(decryptMessages(message + suffix, first.key)).rejects.toThrow(/Invalid ciphertext/);
  }
});

it('rejects ambiguous modern JSON routing without attempting legacy extraction', async () => {
  const extraction = vi.spyOn(legacy, 'decryptMessages');
  const single = vi.spyOn(legacy, 'decryptText');
  try {
    const ambiguous = { ...first.object, message: v2Message };
    const broken = '["\\u00762:bad ' + first.ciphertext;
    for (const text of [JSON.stringify(ambiguous), broken, JSON.stringify([{ ...first.object, iv: [-1] }, v2Message])]) {
      await expect(decryptMessages(text, first.key)).rejects.toThrow(/Invalid ciphertext/);
    }
    expect(extraction).not.toHaveBeenCalled();
    expect(single).not.toHaveBeenCalled();
  } finally {
    single.mockRestore();
    extraction.mockRestore();
  }
});

it('stops stale modern and legacy batches before processing the next item', async () => {
  for (const message of [v2Message, first.ciphertext]) {
    const controller = new AbortController();
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    try {
      const pending = decryptMessages(JSON.stringify([message, message]), first.key, controller.signal);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(decrypt.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      decrypt.mockRestore();
    }
  }
});
