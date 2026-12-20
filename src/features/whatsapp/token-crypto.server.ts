// AES-256-GCM encryption for per-company WhatsApp access tokens at rest.
// Server-only: the key comes from INTEGRATION_TOKEN_ENCRYPTION_KEY (32 bytes,
// base64 or 64 hex chars) and never reaches the browser, logs or the database.
// Stored format: v1.<iv b64>.<auth tag b64>.<ciphertext b64>
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export class TokenCryptoError extends Error {
  constructor(message = 'Criptografia do token não configurada ou inválida no servidor.') {
    super(message);
    this.name = 'TokenCryptoError';
  }
}

function keyBytes(raw: string | undefined): Buffer {
  const value = raw?.trim();
  if (!value) throw new TokenCryptoError();
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new TokenCryptoError();
  return key;
}

export function tokenEncryptionConfigured(env: Record<string, string | undefined> = process.env): boolean {
  try { keyBytes(env['INTEGRATION_TOKEN_ENCRYPTION_KEY']); return true; } catch { return false; }
}

export function encryptToken(plaintext: string, env: Record<string, string | undefined> = process.env): string {
  if (!plaintext) throw new TokenCryptoError('Token vazio não pode ser guardado.');
  const key = keyBytes(env['INTEGRATION_TOKEN_ENCRYPTION_KEY']);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.');
}

export function decryptToken(stored: string, env: Record<string, string | undefined> = process.env): string {
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new TokenCryptoError('Token guardado em formato desconhecido.');
  const key = keyBytes(env['INTEGRATION_TOKEN_ENCRYPTION_KEY']);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1]!, 'base64'));
    decipher.setAuthTag(Buffer.from(parts[2]!, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3]!, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    // Wrong key or tampered ciphertext: never leak details or partial plaintext.
    throw new TokenCryptoError('Não foi possível ler o token guardado. Reconecte o WhatsApp.');
  }
}
