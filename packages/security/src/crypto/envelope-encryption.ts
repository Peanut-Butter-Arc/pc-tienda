import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { EncryptionError, type EncryptedBlob } from '../contracts/index.js';

const EncryptedBlobSchema = z.object({
  algorithm: z.literal('aes-256-gcm'),
  keyVersion: z.number().int().positive(),
  ivB64: z.string().min(1),
  authTagB64: z.string().min(1),
  ciphertextB64: z.string().min(1),
});

function parseKeyMaterial(rawKey: string | Buffer): Buffer {
  if (Buffer.isBuffer(rawKey)) {
    if (rawKey.length !== 32) {
      throw new EncryptionError('La llave maestra AES-256-GCM debe medir exactamente 32 bytes');
    }
    return rawKey;
  }

  const trimmed = rawKey.trim();
  let keyBuf: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    keyBuf = Buffer.from(trimmed, 'hex');
  } else {
    keyBuf = Buffer.from(trimmed, 'base64');
  }

  if (keyBuf.length !== 32) {
    throw new EncryptionError(
      'La llave maestra debe ser de 32 bytes (64 hex chars o base64 equivalente)'
    );
  }
  return keyBuf;
}

function resolveKeyForVersion(
  keyVersion: number,
  keyRing?: Record<number, string | Buffer> | string | Buffer
): Buffer {
  if (typeof keyRing === 'string' || Buffer.isBuffer(keyRing)) {
    return parseKeyMaterial(keyRing);
  }
  if (keyRing && keyRing[keyVersion] !== undefined) {
    return parseKeyMaterial(keyRing[keyVersion]);
  }
  const envKey = process.env['PROVIDER_ENCRYPTION_MASTER_KEY'];
  if (envKey) {
    return parseKeyMaterial(envKey);
  }
  throw new EncryptionError(`No existe llave de cifrado configurada para keyVersion=${keyVersion}`);
}

/**
 * Cifrado autenticado AES-256-GCM con IV aleatorio único de 96 bits y AAD ligada a keyVersion (R-SEC-03).
 */
export function encryptProviderSecret(
  plaintext: string,
  keyVersion = 1,
  masterKeyOrKeyRing?: string | Buffer | Record<number, string | Buffer>
): EncryptedBlob {
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new EncryptionError('keyVersion debe ser un entero positivo');
  }

  const key = resolveKeyForVersion(keyVersion, masterKeyOrKeyRing);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`keyVersion:${keyVersion}`, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    algorithm: 'aes-256-gcm',
    keyVersion,
    ivB64: iv.toString('base64'),
    authTagB64: authTag.toString('base64'),
    ciphertextB64: encrypted.toString('base64'),
  };
}

export function decryptProviderSecret(
  blob: EncryptedBlob,
  masterKeyOrKeyRing?: string | Buffer | Record<number, string | Buffer>
): string {
  const parsed = EncryptedBlobSchema.safeParse(blob);
  if (!parsed.success) {
    throw new EncryptionError('Blob cifrado inválido', { issues: parsed.error.issues });
  }

  const { keyVersion, ivB64, authTagB64, ciphertextB64 } = parsed.data;
  const key = resolveKeyForVersion(keyVersion, masterKeyOrKeyRing);
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (iv.length !== 12 || authTag.length !== 16) {
    throw new EncryptionError('Longitud inválida de IV o AuthTag en blob cifrado');
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`keyVersion:${keyVersion}`, 'utf8'));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new EncryptionError('Fallo al descifrar secreto (clave incorrecta o payload alterado)', {
      reason: err instanceof Error ? err.message : 'decrypt_failed',
    });
  }
}

/**
 * Rota un secreto cifrado desde su keyVersion original hacia targetKeyVersion (R-SEC-03).
 */
export function rotateProviderSecret(
  blob: EncryptedBlob,
  targetKeyVersion: number,
  keyRing: Record<number, string | Buffer>
): EncryptedBlob {
  const plaintext = decryptProviderSecret(blob, keyRing);
  return encryptProviderSecret(plaintext, targetKeyVersion, keyRing);
}
