const textEncoder = new TextEncoder();

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production';
}

/**
 * Returns the UTF-8 encoded JWT signing secret for session and OAuth tokens.
 * Fails closed in production if JWT_SECRET is missing or blank.
 */
export function getJwtSecretBytes(): Uint8Array {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    if (isProductionRuntime()) {
      throw new Error('FATAL: JWT_SECRET environment variable is required in production.');
    }
    return textEncoder.encode('dev-only-insecure-jwt-secret-do-not-use-in-prod');
  }
  return textEncoder.encode(secret);
}

/**
 * Returns an independent high-entropy secret for signing protected media URLs (st_token).
 * Fails closed in production if MEDIA_SIGNING_SECRET (or CONTENT_SIGNING_SECRET) is missing or blank.
 */
export function getMediaSigningSecret(): string {
  const secret =
    process.env.MEDIA_SIGNING_SECRET?.trim() ||
    process.env.CONTENT_SIGNING_SECRET?.trim();
  if (!secret) {
    if (isProductionRuntime()) {
      throw new Error(
        'FATAL: MEDIA_SIGNING_SECRET environment variable is required in production.'
      );
    }
    return 'dev-only-insecure-media-secret-do-not-use-in-prod';
  }
  return secret;
}

/**
 * Returns the secret used to derive the AES-256-GCM key for stored credential encryption.
 * Fails closed in production if neither ENCRYPTION_SECRET nor JWT_SECRET is configured.
 */
export function getEncryptionSecret(overrideSecret?: string): string {
  const secret =
    overrideSecret?.trim() ||
    process.env.ENCRYPTION_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  if (!secret) {
    if (isProductionRuntime()) {
      throw new Error(
        'FATAL: ENCRYPTION_SECRET or JWT_SECRET environment variable is required in production.'
      );
    }
    return 'dev-only-insecure-encryption-secret-do-not-use-in-prod';
  }
  return secret;
}
