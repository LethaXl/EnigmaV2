import { expect, it } from 'vitest';
import fixtures from './legacy.fixtures.json';
import { encryptText, decryptText, decryptMessages } from './legacyCrypto';

// Captured with the original src/crypto.js before migration.
it.each(fixtures)('reads both legacy formats for "$text"', async ({ text, key, ciphertext, object }) => {
    expect(await decryptMessages(ciphertext, key)).toBe(text);
    expect(await decryptMessages(JSON.stringify(object), key)).toBe(text);
});

it.each(fixtures)('round-trips "$text" with the legacy wire format', async ({ text, key }) => {
    const encoded = await encryptText(text, key);
    const [iv, payload] = encoded.split(':');
    expect(atob(iv)).toHaveLength(12);
    expect(atob(payload)).toHaveLength(new TextEncoder().encode(text).length + 16);
    expect(await decryptText(encoded, key)).toBe(text);
});

const [first, second] = fixtures;
const expected = first.text + '\n' + second.text;

it('preserves order for JSON objects and strings in one batch', async () => {
    const input = JSON.stringify([first.object, second.ciphertext]);
    expect(await decryptMessages(input, first.key)).toBe(expected);
});

it.each(['\n', ' + '])('extracts messages separated by %j', async separator => {
    const input = [first.ciphertext, second.ciphertext].join(separator);
    expect(await decryptMessages(input, first.key)).toBe(expected);
});

it('rejects a wrong key', async () => {
    await expect(decryptMessages(first.ciphertext, 'wrong')).rejects.toThrow();
});
