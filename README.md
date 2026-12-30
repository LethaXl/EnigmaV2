# Enigma II

[Live website](https://enigma-v2.vercel.app/)

Enigma II is an open-source, browser-based application for encrypting and decrypting text with a shared secret key. All cryptographic operations are performed locally using the Web Crypto API. The application does not transmit messages or secret keys to a server or persist them in browser storage.

## Features

- Client-side encryption and decryption using AES-256-GCM.
- Passphrase-based key derivation with PBKDF2-SHA-256.
- Encrypted messages encoded as a single Base64 string.
- Individual and batch decryption.
- Responsive desktop and mobile interfaces.
- Resizable editors with clipboard controls.
- No accounts, backend services or application data storage.

## Encryption

| Parameter | Specification |
| --- | --- |
| Cipher | AES-256-GCM |
| Key derivation | PBKDF2-SHA-256 |
| Iterations | 600,000 |
| Salt | Random 128 bits per message |
| Initialization vector | Random 96 bits per message |
| Authentication tag | 128 bits |
| Passphrase length for encryption | 1–256 Unicode code points |

Encrypted messages use a versioned binary envelope encoded as a single Base64 string.

```text
ENIGMA | Version | Salt | IV | Ciphertext | Authentication tag
```

Use a strong passphrase and share it separately from the encrypted message. Spaces, case and Unicode composition matter.


## Tech Stack

- React
- TypeScript
- Vite
- Tailwind CSS
- Web Crypto API

## Development

Requires Node.js 24 and npm. No environment variables or API keys are required.

```bash
git clone https://github.com/LethaXl/EnigmaV2.git
cd EnigmaV2
npm ci
npm run dev
```

Open the local URL provided by Vite. Encryption and clipboard functionality require localhost or HTTPS.

### Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm test` | Run automated tests |
| `npm run typecheck` | Check TypeScript |
| `npm run build` | Create the production build |
| `npm run preview` | Preview the production build |

## License

Licensed under the [MIT License](LICENSE). See the [third-party notices](public/THIRD-PARTY-NOTICES.txt) for bundled libraries and fonts.
