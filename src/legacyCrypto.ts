type LegacyMessage = { iv: number[]; encrypted: number[] };

// Helper functions for Base64 conversion
function arrayBufferToBase64(buffer: ArrayBuffer) {
    const binary = String.fromCharCode(...new Uint8Array(buffer));
    return globalThis.btoa(binary);
}

function base64ToArrayBuffer(base64: string) {
    const binary = globalThis.atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

export async function encryptText(text: string, key: string) {
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    const encodedKey = encoder.encode(key.padEnd(32, '0').slice(0, 32)); // AES-256 key

    const cryptoKey = await crypto.subtle.importKey("raw", encodedKey, "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12)); // Initialization vector
    const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, data);

    // Return Base64 encoded string: iv:ciphertext
    const ivBase64 = arrayBufferToBase64(iv.buffer);
    const encryptedBase64 = arrayBufferToBase64(encrypted);
    return ivBase64 + ':' + encryptedBase64;
}

export async function decryptText(encryptedData: string | LegacyMessage, key: string) {
    const decoder = new TextDecoder();
    const encodedKey = new TextEncoder().encode(key.padEnd(32, '0').slice(0, 32));

    const cryptoKey = await crypto.subtle.importKey("raw", encodedKey, "AES-GCM", false, ["decrypt"]);
    let iv, encrypted;


    if (typeof encryptedData === 'string') {
        const parts = encryptedData.split(':');
        if (parts.length < 2) throw new Error("Invalid encrypted data format.");
        const ivBase64 = parts.shift()!;
        const encryptedBase64 = parts.join(':');
        iv = new Uint8Array(base64ToArrayBuffer(ivBase64));
        encrypted = new Uint8Array(base64ToArrayBuffer(encryptedBase64));
    } else {
        // Fallback for previous format
        if (!Array.isArray(encryptedData?.iv) || !Array.isArray(encryptedData?.encrypted) ||
            !encryptedData.iv.length || !encryptedData.encrypted.length) {
            throw new Error("Invalid encrypted data format.");
        }
        iv = new Uint8Array(encryptedData.iv);
        encrypted = new Uint8Array(encryptedData.encrypted);
    }

    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, encrypted);
    return decoder.decode(decrypted);
}

export async function decryptMessages(text: string, key: string, signal?: AbortSignal) {
    const decryptedResults: string[] = [];
    try {
        const parsed = JSON.parse(text);
        const encryptedObjects = Array.isArray(parsed) ? parsed : [parsed];
        if (!encryptedObjects.length) throw new Error("Invalid encrypted data format.");
        for (const obj of encryptedObjects) {
            signal?.throwIfAborted();
            const result = await decryptText(obj, key);
            decryptedResults.push(result);
        }
    } catch (jsonError) {
        signal?.throwIfAborted();
        // As in the original App.js, extract whole pairs before attempting
        // whitespace-tolerant Base64 decoding. Padding terminates a match.
        // Start only at token boundaries to avoid rescanning long Base64 runs.
        const regex = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]+={0,2}:[A-Za-z0-9+/]+={0,2}/g;
        // Preserve compact '+' batches supported by the redesigned app too.
        const matches = text.replace(/([A-Za-z0-9+/=]{22})\+(?=[A-Za-z0-9+/]{16}:)/g, '$1 ').match(regex);
        if (matches && matches.length > 0) {
            for (const match of matches) {
                signal?.throwIfAborted();
                try {
                    decryptedResults.push(await decryptText(match, key));
                } catch (error) {
                    signal?.throwIfAborted();
                    // A soft line break can split a single payload before its tag.
                    if (matches.length !== 1 || !/^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=\s]+$/.test(text.trim()) ||
                        match === text.trim()) throw error;
                    return decryptText(text, key);
                }
            }
        } else if (jsonError instanceof DOMException && jsonError.name === 'OperationError') {
            throw jsonError;
        } else if (/^[A-Za-z0-9+/=]+\s*:[A-Za-z0-9+/=\s]+$/.test(text.trim())) {
            return decryptText(text, key);
        } else {
            const parts = text.split(/[\n+]+/).filter(part => part.trim() !== '');
            for (const part of parts) {
                signal?.throwIfAborted();
                const result = await decryptText(part, key);
                decryptedResults.push(result);
            }
        }
    }
    return decryptedResults.join('\n');
}
