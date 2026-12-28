// 선택 기능인 기록 잠금에 쓰는 암호화(PBKDF2-SHA256 → AES-GCM). 비밀번호와 키는 저장하지 않는다.
export const KDF_ITERATIONS = 600_000;

export type Envelope = { v: 1; iter: number; salt: string; iv: string; data: string };

export type LockKey = { key: CryptoKey; salt: string; iter: number };

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function parseEnvelope(raw: string): Envelope {
  const value = JSON.parse(raw) as Envelope;
  if (value?.v !== 1 || !value.salt || !value.iv || !value.data || !value.iter) {
    throw new Error("unknown envelope");
  }
  return value;
}

export async function deriveLockKey(
  password: string,
  salt = toBase64(crypto.getRandomValues(new Uint8Array(16))),
  iter = KDF_ITERATIONS,
): Promise<LockKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations: iter },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { key, salt, iter };
}

export async function encryptText(lock: LockKey, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, lock.key, new TextEncoder().encode(text));
  const envelope: Envelope = { v: 1, iter: lock.iter, salt: lock.salt, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
  return JSON.stringify(envelope);
}

export async function decryptText(lock: LockKey, raw: string): Promise<string> {
  const { iv, data } = parseEnvelope(raw);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, lock.key, fromBase64(data));
  return new TextDecoder().decode(plain);
}
