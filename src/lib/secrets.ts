const textEncoder = new TextEncoder();

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production';
}

const MIN_SECRET_BYTES = 32;

/**
 * Returns the UTF-8 encoded JWT signing secret for session and OAuth tokens.
 * Fails closed in production if JWT_SECRET is missing, blank, or shorter than 32 bytes.
 */
export function getJwtSecretBytes(): Uint8Array {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    if (isProductionRuntime()) {
      throw new Error('FATAL: JWT_SECRET environment variable is required in production.');
    }
    return textEncoder.encode('dev-only-insecure-jwt-secret-do-not-use-in-prod');
  }
  const encoded = textEncoder.encode(secret);
  if (isProductionRuntime() && encoded.length < MIN_SECRET_BYTES) {
    throw new Error(
      `FATAL: JWT_SECRET must be at least ${MIN_SECRET_BYTES} bytes in production.`
    );
  }
  return encoded;
}

/**
 * Returns an independent high-entropy secret for signing protected media URLs (st_token).
 * Fails closed in production if MEDIA_SIGNING_SECRET (or CONTENT_SIGNING_SECRET) is missing, blank, or shorter than 32 bytes.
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
  if (isProductionRuntime() && textEncoder.encode(secret).length < MIN_SECRET_BYTES) {
    throw new Error(
      `FATAL: MEDIA_SIGNING_SECRET must be at least ${MIN_SECRET_BYTES} bytes in production.`
    );
  }
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (isProductionRuntime() && jwtSecret && secret === jwtSecret) {
    throw new Error(
      'FATAL: MEDIA_SIGNING_SECRET must be distinct from JWT_SECRET in production.'
    );
  }
  return secret;
}

/**
 * Returns an independent secret used to derive the AES-256-GCM key for stored credential encryption.
 * Fails closed in production if ENCRYPTION_SECRET is missing, < 32 bytes, or duplicates JWT_SECRET / MEDIA_SIGNING_SECRET.
 */
export function getEncryptionSecret(overrideSecret?: string): string {
  const secret =
    overrideSecret?.trim() ||
    process.env.ENCRYPTION_SECRET?.trim();
  if (!secret) {
    if (isProductionRuntime()) {
      throw new Error(
        'FATAL: ENCRYPTION_SECRET environment variable is required in production.'
      );
    }
    return 'dev-only-insecure-encryption-secret-do-not-use-in-prod';
  }
  if (!overrideSecret && isProductionRuntime()) {
    if (textEncoder.encode(secret).length < MIN_SECRET_BYTES) {
      throw new Error(
        `FATAL: ENCRYPTION_SECRET must be at least ${MIN_SECRET_BYTES} bytes in production.`
      );
    }
    const jwtSecret = process.env.JWT_SECRET?.trim();
    const mediaSecret =
      process.env.MEDIA_SIGNING_SECRET?.trim() || process.env.CONTENT_SIGNING_SECRET?.trim();
    if ((jwtSecret && secret === jwtSecret) || (mediaSecret && secret === mediaSecret)) {
      throw new Error(
        'FATAL: ENCRYPTION_SECRET must be distinct from JWT_SECRET and MEDIA_SIGNING_SECRET in production.'
      );
    }
  }
  return secret;
}
