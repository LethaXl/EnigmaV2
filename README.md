# Enigma II

[Live website](https://enigma-v2.vercel.app/)

Enigma II is a browser-based tool for encrypting and decrypting text with a shared secret key. The application processes messages and keys locally using the Web Crypto API. It does not send them to a server or save them in browser storage.

## Features

- Encrypt text with a single-line passphrase and copy the result as one Base64 string.
- Decrypt individual messages or batches, including supported JSON arrays and mixed formats.
- Use separate input and read-only output editors with clipboard controls on desktop and mobile.

Use a strong passphrase and share it separately from the encrypted message. New encryption accepts 1–256 Unicode code points. Spaces, case and Unicode composition matter. Decryption still accepts longer keys used by earlier versions.

## Encryption

| Parameter | New messages |
| --- | --- |
| Cipher | AES-256-GCM |
| Key derivation | PBKDF2-SHA-256, 600,000 iterations |
| Salt | Random 128 bits per message |
| Initialization vector (IV) | Random 96 bits per message |
| Authentication tag | 128 bits |

Messages and passphrases use UTF-8. The current writer encodes a versioned binary envelope as a single standard Base64 string. The fields appear in this order.

```text
ENIGMA (6 ASCII bytes) | version (0x03) | salt (16 bytes) | IV (12 bytes) | ciphertext | tag (16 bytes)
```

The bars illustrate field boundaries. They are not part of the encoded message.

### Backward compatibility

Enigma II automatically detects three formats during decryption.

- **Current (v3)** — the Base64 binary envelope above.
- **Previous (v2)** — `v2:Base64(salt):Base64(IV):Base64(ciphertext + tag)`, with the same cryptographic parameters as v3.
- **Legacy** — `Base64(IV):Base64(ciphertext + tag)` or JSON objects containing `iv` and `encrypted` byte arrays.

Legacy messages retain their weaker original key derivation. The original implementation padded or truncated the key and used its bytes directly, without a salt or password-based key derivation. To upgrade a legacy message, decrypt it and encrypt the plaintext again with a strong passphrase.

Enigma II has not undergone an independent security audit.

## Development

Built with React 19, TypeScript, Vite and Tailwind CSS v4. Vitest runs the test suite. Geist and Geist Mono are served locally.

Use Node.js 24 and npm. No application environment variables or API keys are required.

```sh
git clone https://github.com/LethaXl/EnigmaV2.git
cd EnigmaV2
npm ci
npm run dev
```

Open the local URL printed by Vite. Use localhost or HTTPS for Web Crypto and clipboard access. Your browser may require permission to access the clipboard.

| Command | Purpose |
| --- | --- |
| `npm test` | Run the full test suite once |
| `npm run typecheck` | Check TypeScript without emitting files |
| `npm run build` | Check types and build the production site in `dist/` |
| `npm run preview` | Serve the production build locally |

Vercel uses the Vite preset, runs `npm run build` from the repository root and serves `dist/`. See [vercel.json](vercel.json).

## License

Enigma II is licensed under the [MIT License](LICENSE). See the [third-party notices](public/THIRD-PARTY-NOTICES.txt) for bundled libraries and fonts.
