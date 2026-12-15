import assert from 'node:assert';
import crypto from 'node:crypto';

// Force production semantics for secret & fail-closed checks
(process.env as Record<string, string | undefined>).NODE_ENV = 'production';
delete process.env.JWT_SECRET;
delete process.env.MEDIA_SIGNING_SECRET;
delete process.env.CONTENT_SIGNING_SECRET;
delete process.env.ENCRYPTION_SECRET;
delete process.env.ENCRYPTION_SECRET_PREVIOUS;

import {
  getJwtSecretBytes,
  getMediaSigningSecret,
  getEncryptionSecret,
} from '../src/lib/secrets';
import {
  createSessionToken,
  verifySessionToken,
} from '../src/lib/auth';
import {
  createSignedMediaToken,
  verifySignedMediaToken,
} from '../src/lib/content-security';
import {
  encryptSecret,
  decryptSecret,
} from '../src/lib/security';
import {
  isStrictTenantMatch,
  canManageCourse,
  validateUploadedFileContent,
} from '../src/lib/upload-security';

async function run() {
  console.log('=== Running MTL-SEC-001..004 Security Regression Suite ===');

  // -----------------------------------------------------------------------
  // MTL-SEC-004: Production Secrets, Length, Independence & Rotation
  // -----------------------------------------------------------------------
  assert.throws(() => getJwtSecretBytes(), /JWT_SECRET environment variable is required/);
  await assert.rejects(
    () => createSessionToken({ id: 'u1', name: 'Test', email: 't@example.com', role: 'STUDENT' }),
    /JWT_SECRET environment variable is required/
  );

  // Short (<32 bytes) secrets rejected
  process.env.JWT_SECRET = 'short-key';
  assert.throws(() => getJwtSecretBytes(), /at least 32 bytes/);

  // Valid JWT_SECRET
  process.env.JWT_SECRET = 'jwt-v1-high-entropy-0123456789abcdef0123456789';

  // MEDIA_SIGNING_SECRET unset fails closed even with JWT_SECRET set
  assert.throws(() => getMediaSigningSecret(), /MEDIA_SIGNING_SECRET environment variable is required/);

  // MEDIA_SIGNING_SECRET < 32 bytes fails closed
  process.env.MEDIA_SIGNING_SECRET = 'short-media-key';
  assert.throws(() => getMediaSigningSecret(), /at least 32 bytes/);

  // MEDIA_SIGNING_SECRET identical to JWT_SECRET fails closed
  process.env.MEDIA_SIGNING_SECRET = process.env.JWT_SECRET;
  assert.throws(() => getMediaSigningSecret(), /distinct from JWT_SECRET/);

  // Valid independent MEDIA_SIGNING_SECRET
  process.env.MEDIA_SIGNING_SECRET = 'media-v1-high-entropy-fedcba9876543210fedcba98';

  // ENCRYPTION_SECRET unset fails closed even with JWT_SECRET & MEDIA_SIGNING_SECRET set
  assert.throws(() => getEncryptionSecret(), /ENCRYPTION_SECRET environment variable is required/);

  // ENCRYPTION_SECRET < 32 bytes fails closed
  process.env.ENCRYPTION_SECRET = 'short-enc-key';
  assert.throws(() => getEncryptionSecret(), /at least 32 bytes/);

  // ENCRYPTION_SECRET identical to JWT_SECRET fails closed
  process.env.ENCRYPTION_SECRET = process.env.JWT_SECRET;
  assert.throws(() => getEncryptionSecret(), /distinct from JWT_SECRET/);

  // Valid independent ENCRYPTION_SECRET
  process.env.ENCRYPTION_SECRET = 'enc-v1-high-entropy-aabbccddeeff00112233445566';

  // JWT rotation invalidates old tokens
  const sTok1 = await createSessionToken({ id: 'u1', name: 'Test', email: 't@example.com', role: 'STUDENT', sessionVersion: 1 });
  assert.strictEqual((await verifySessionToken(sTok1))?.id, 'u1');
  process.env.JWT_SECRET = 'jwt-v2-rotated-high-entropy-99887766554433221100';
  assert.strictEqual(await verifySessionToken(sTok1), null);

  // Encryption key rotation with ENCRYPTION_SECRET_PREVIOUS recovers & re-encrypts data
  const originalPlaintext = 'rzp_live_secret_token_value_12345';
  const encryptedV1 = encryptSecret(originalPlaintext);
  assert(encryptedV1.includes(':'), 'Expected iv:authTag:ciphertext format');

  const oldEncSecret = process.env.ENCRYPTION_SECRET;
  process.env.ENCRYPTION_SECRET = 'enc-v2-rotated-high-entropy-112233445566778899';
  // Without ENCRYPTION_SECRET_PREVIOUS, old ciphertext cannot be decrypted
  assert.strictEqual(decryptSecret(encryptedV1), '');

  // With ENCRYPTION_SECRET_PREVIOUS set, old ciphertext is recovered and can be re-encrypted
  process.env.ENCRYPTION_SECRET_PREVIOUS = oldEncSecret;
  const recovered = decryptSecret(encryptedV1);
  assert.strictEqual(recovered, originalPlaintext);
  const reEncryptedV2 = encryptSecret(recovered);
  delete process.env.ENCRYPTION_SECRET_PREVIOUS;
  assert.strictEqual(decryptSecret(reEncryptedV2), originalPlaintext);

  console.log('[PASS] MTL-SEC-004.1: Missing JWT_SECRET, MEDIA_SIGNING_SECRET, and ENCRYPTION_SECRET fail closed in production.');
  console.log('[PASS] MTL-SEC-004.2: Secrets < 32 bytes fail closed for JWT_SECRET, MEDIA_SIGNING_SECRET, and ENCRYPTION_SECRET.');
  console.log('[PASS] MTL-SEC-004.3: Duplicated/non-distinct secrets fail closed in production.');
  console.log('[PASS] MTL-SEC-004.4: JWT_SECRET rotation immediately invalidates prior session tokens.');
  console.log('[PASS] MTL-SEC-004.5: ENCRYPTION_SECRET_PREVIOUS recovers encrypted DB values & re-encrypts with new key.');

  // -----------------------------------------------------------------------
  // MTL-SEC-001: Signed Media Token Exact Binding & Expiry
  // -----------------------------------------------------------------------
  const mediaTok = createSignedMediaToken({
    userId: 'student-1',
    userEmail: 's1@example.com',
    courseId: 'course-1',
    lessonId: 'lesson-1',
    resourceType: 'VIDEO',
    fileName: 'lecture-1.m4v',
    allowDownload: false,
    ttlMinutes: 10,
  });

  // Exact match succeeds
  assert.strictEqual(
    verifySignedMediaToken(mediaTok.token, 'student-1', 'lesson-1', 'course-1', 'VIDEO', 'lecture-1.m4v').valid,
    true
  );
  // Different file in same lesson fails
  assert.strictEqual(
    verifySignedMediaToken(mediaTok.token, 'student-1', 'lesson-1', 'course-1', 'VIDEO', 'slides.pdf').valid,
    false
  );
  // Wrong mediaType fails
  assert.strictEqual(
    verifySignedMediaToken(mediaTok.token, 'student-1', 'lesson-1', 'course-1', 'PDF', 'lecture-1.m4v').valid,
    false
  );
  // Token without mandatory exp fails
  const noExpBody = Buffer.from(
    JSON.stringify({ userId: 'student-1', courseId: 'course-1', lessonId: 'lesson-1', mediaType: 'VIDEO' })
  ).toString('base64url');
  const noExpSig = crypto.createHmac('sha256', getMediaSigningSecret()).update(noExpBody).digest('base64url');
  assert.strictEqual(verifySignedMediaToken(`${noExpBody}.${noExpSig}`).valid, false);

  // Tampered signature fails
  assert.strictEqual(verifySignedMediaToken(`${mediaTok.token}tampered`).valid, false);

  console.log('[PASS] MTL-SEC-001.1: Signed media token enforces exact fileName binding (rejects other files in same lesson).');
  console.log('[PASS] MTL-SEC-001.2: Signed media token enforces exact mediaType binding (VIDEO token cannot authorize PDF).');
  console.log('[PASS] MTL-SEC-001.3: Signed media token enforces mandatory exp claim and rejects tampered signatures.');

  // -----------------------------------------------------------------------
  // MTL-SEC-002: Strict Tenant Isolation & Complete File-Content Validation
  // -----------------------------------------------------------------------
  const orglessAdmin = { id: 'adm-1', name: 'Orgless Admin', email: 'a@x.com', role: 'ADMIN' as const, organizationId: null };
  const orgAdminB = { id: 'adm-2', name: 'Org B Admin', email: 'b@x.com', role: 'ADMIN' as const, organizationId: 'org-b' };
  const superAdmin = { id: 'sa-1', name: 'Super Admin', email: 'sa@x.com', role: 'SUPER_ADMIN' as const, organizationId: null };

  assert.strictEqual(isStrictTenantMatch('org-a', orglessAdmin), false);
  assert.strictEqual(isStrictTenantMatch('org-a', orgAdminB), false);
  assert.strictEqual(isStrictTenantMatch('org-a', superAdmin), true);
  assert.strictEqual(canManageCourse(orglessAdmin, { instructorId: 'inst-1', organizationId: 'org-a' }), false);

  // Magic-byte validation checks
  assert.strictEqual(validateUploadedFileContent(Buffer.from('MZ\x90\x00evil'), '.mp4', 'video/mp4').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('<svg onload=alert(1)>'), '.svg', 'image/svg+xml').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('not-an-mp3'), '.mp3', 'audio/mpeg').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), '.mp3', 'audio/mpeg').valid, true);
  assert.strictEqual(validateUploadedFileContent(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), '.doc').valid, true);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('fake-doc'), '.doc').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('Rar!\x1a\x07\x00'), '.rar').valid, true);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('OggS\x00\x02'), '.ogg').valid, true);

  console.log('[PASS] MTL-SEC-002.1: Strict tenant isolation blocks orgless ADMIN and cross-org ADMIN on org-scoped courses.');
  console.log('[PASS] MTL-SEC-002.2: Magic-byte validation blocks disguised executables, SVG XSS, and invalid signatures.');
  console.log('[PASS] MTL-SEC-002.3: Magic-byte validation accepts valid MP3/ID3, OLE DOC, RAR, and OGG signatures.');
  console.log('ALL SECURITY REGRESSION TESTS PASSED!');
}

run().catch((err) => {
  console.error('SECURITY TEST FAILED:', err);
  process.exit(1);
});
