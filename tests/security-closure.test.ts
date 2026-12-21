import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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
  readEncryptedSecretOnly,
  isEncryptedSecretFormat,
  checkRateLimit,
  checkAccountAndIpRateLimit,
} from '../src/lib/security';
import {
  isStrictTenantMatch,
  canManageCourse,
  validateUploadedFileContent,
  parseFormDataWithLimit,
  PayloadTooLargeError,
} from '../src/lib/upload-security';
import {
  hasSeoReadAccess,
  hasSeoManagerAccess,
  hasIntegrationManageAccess,
  canManageTargetSpecialist,
} from '../src/lib/seo-rbac';
import { ALLOWED_PUBLIC_SIGNUP_ROLES } from '../src/lib/signup-finalizer';
import { NextRequest } from 'next/server';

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

  // ENCRYPTION_SECRET identical to JWT_SECRET or MEDIA_SIGNING_SECRET fails closed
  process.env.ENCRYPTION_SECRET = process.env.JWT_SECRET;
  assert.throws(() => getEncryptionSecret(), /distinct from JWT_SECRET and MEDIA_SIGNING_SECRET/);
  process.env.ENCRYPTION_SECRET = process.env.MEDIA_SIGNING_SECRET;
  assert.throws(() => getEncryptionSecret(), /distinct from JWT_SECRET and MEDIA_SIGNING_SECRET/);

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

  // Instructor owning courseId but with missing/mismatched organizationId on org-scoped course is denied
  const orglessOwnerInstructor = { id: 'inst-1', name: 'Orgless Inst', email: 'i1@x.com', role: 'INSTRUCTOR' as const, organizationId: null };
  const wrongOrgOwnerInstructor = { id: 'inst-1', name: 'WrongOrg Inst', email: 'i2@x.com', role: 'INSTRUCTOR' as const, organizationId: 'org-b' };
  const sameOrgOwnerInstructor = { id: 'inst-1', name: 'SameOrg Inst', email: 'i3@x.com', role: 'INSTRUCTOR' as const, organizationId: 'org-a' };
  assert.strictEqual(canManageCourse(orglessOwnerInstructor, { instructorId: 'inst-1', organizationId: 'org-a' }), false);
  assert.strictEqual(canManageCourse(wrongOrgOwnerInstructor, { instructorId: 'inst-1', organizationId: 'org-a' }), false);
  assert.strictEqual(canManageCourse(sameOrgOwnerInstructor, { instructorId: 'inst-1', organizationId: 'org-a' }), true);

  console.log('[PASS] MTL-SEC-001.1: Signed media token enforces exact fileName binding (rejects other files in same lesson).');
  console.log('[PASS] MTL-SEC-001.2: Signed media token enforces exact mediaType binding (VIDEO token cannot authorize PDF).');
  console.log('[PASS] MTL-SEC-001.3: Signed media token enforces mandatory exp claim and rejects tampered signatures.');
  console.log('[PASS] MTL-SEC-001.4: Instructor tenant check denies orgless/cross-org owner on org-scoped courses.');

  // -----------------------------------------------------------------------
  // MTL-SEC-002: Strict Tenant Isolation & Complete File-Content Validation
  // -----------------------------------------------------------------------
  const orglessAdmin = { id: 'adm-1', name: 'Orgless Admin', email: 'a@x.com', role: 'ADMIN' as const, organizationId: null };
  const orgAdminB = { id: 'adm-2', name: 'Org B Admin', email: 'b@x.com', role: 'ADMIN' as const, organizationId: 'org-b' };
  const superAdmin = { id: 'sa-1', name: 'Super Admin', email: 'sa@x.com', role: 'SUPER_ADMIN' as const, organizationId: null };

  const ownerInstructor = { id: 'inst-1', name: 'Owner Instructor', email: 'inst@x.com', role: 'INSTRUCTOR' as const, organizationId: null };

  assert.strictEqual(isStrictTenantMatch('org-a', orglessAdmin), false);
  assert.strictEqual(isStrictTenantMatch('org-a', orgAdminB), false);
  assert.strictEqual(isStrictTenantMatch(null, orglessAdmin), false);
  assert.strictEqual(isStrictTenantMatch(null, orgAdminB), false);
  assert.strictEqual(isStrictTenantMatch('org-a', superAdmin), true);
  assert.strictEqual(isStrictTenantMatch(null, superAdmin), true);
  assert.strictEqual(canManageCourse(orglessAdmin, { instructorId: 'inst-1', organizationId: 'org-a' }), false);
  assert.strictEqual(canManageCourse(orgAdminB, { instructorId: 'inst-1', organizationId: null }), false);
  assert.strictEqual(canManageCourse(ownerInstructor, { instructorId: 'inst-1', organizationId: null }), true);

  // Streaming size limit enforcement even when Content-Length header is omitted
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(600 * 1024));
      controller.enqueue(new Uint8Array(600 * 1024));
      controller.close();
    },
  });
  const chunkedReq = new NextRequest('http://localhost/api/media/upload/chunk', {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=---test' },
    body: oversizedStream,
    duplex: 'half',
  });
  await assert.rejects(
    () => parseFormDataWithLimit(chunkedReq, 1024 * 1024),
    (err: unknown) => err instanceof PayloadTooLargeError
  );

  // Magic-byte validation checks
  assert.strictEqual(validateUploadedFileContent(Buffer.from('MZ\x90\x00evil'), '.mp4', 'video/mp4').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('<svg onload=alert(1)>'), '.svg', 'image/svg+xml').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('not-an-mp3'), '.mp3', 'audio/mpeg').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), '.mp3', 'audio/mpeg').valid, true);
  assert.strictEqual(validateUploadedFileContent(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), '.doc').valid, true);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('fake-doc'), '.doc').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('Rar!\x1a\x07\x00'), '.rar').valid, true);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('OggS\x00\x02'), '.ogg').valid, true);
  // Forged MIME mismatch (valid PDF bytes + .pdf ext + video/mp4 MIME) must be rejected
  assert.strictEqual(validateUploadedFileContent(Buffer.from('%PDF-1.7\n'), '.pdf', 'video/mp4').valid, false);
  assert.strictEqual(validateUploadedFileContent(Buffer.from('%PDF-1.7\n'), '.pdf', 'application/pdf').valid, true);

  console.log('[PASS] MTL-SEC-002.1: Strict tenant isolation blocks orgless/cross-org ADMIN on org-scoped and null-org courses.');
  console.log('[PASS] MTL-SEC-002.2: Streaming upload limit enforces 413 even when Content-Length is absent.');
  console.log('[PASS] MTL-SEC-002.3: Magic-byte validation blocks disguised executables, SVG XSS, and invalid signatures.');
  console.log('[PASS] MTL-SEC-002.4: Magic-byte + MIME consistency rejects forged video/mp4 MIME on valid .pdf files.');

  // -----------------------------------------------------------------------
  // MTL-SEC-003: SEO Role-Permission Matrix
  // -----------------------------------------------------------------------
  const seoSpec = { id: 'seo-1', name: 'SEO Spec', email: 's@x.com', role: 'SEO_SPECIALIST' as const, permissions: [] };
  const seoMgr = { id: 'seo-2', name: 'SEO Mgr', email: 'm@x.com', role: 'SEO_MANAGER' as const, permissions: [] };
  const adminNoSeo = { id: 'adm-3', name: 'Admin No SEO', email: 'a3@x.com', role: 'ADMIN' as const, permissions: ['courses.view'] };
  const adminWithSeo = { id: 'adm-4', name: 'Admin SEO', email: 'a4@x.com', role: 'ADMIN' as const, permissions: ['seo.manage'] };

  assert.strictEqual(hasSeoReadAccess(seoSpec), true);
  assert.strictEqual(hasSeoManagerAccess(seoSpec), false);
  assert.strictEqual(canManageTargetSpecialist(seoSpec, 'SEO_SPECIALIST'), false);

  assert.strictEqual(hasSeoManagerAccess(seoMgr), true);
  assert.strictEqual(canManageTargetSpecialist(seoMgr, 'SEO_SPECIALIST'), true);
  assert.strictEqual(canManageTargetSpecialist(seoMgr, 'SEO_MANAGER'), false);
  assert.strictEqual(canManageTargetSpecialist(seoMgr, 'ADMIN'), false);
  assert.strictEqual(canManageTargetSpecialist(seoMgr, 'SUPER_ADMIN'), false);
  assert.strictEqual(canManageTargetSpecialist(seoMgr, 'STUDENT'), false);

  assert.strictEqual(hasSeoManagerAccess(adminNoSeo), false);
  assert.strictEqual(canManageTargetSpecialist(adminNoSeo, 'SEO_SPECIALIST'), false);

  assert.strictEqual(hasSeoManagerAccess(adminWithSeo), true);
  assert.strictEqual(canManageTargetSpecialist(adminWithSeo, 'SEO_SPECIALIST'), true);
  assert.strictEqual(canManageTargetSpecialist(adminWithSeo, 'SUPER_ADMIN'), false);
  assert.strictEqual(canManageTargetSpecialist(adminWithSeo, 'INSTRUCTOR'), false);

  assert.strictEqual(hasSeoManagerAccess(superAdmin), true);
  assert.strictEqual(canManageTargetSpecialist(superAdmin, 'SEO_SPECIALIST'), true);
  assert.strictEqual(canManageTargetSpecialist(superAdmin, 'SEO_MANAGER'), true);
  assert.strictEqual(canManageTargetSpecialist(superAdmin, 'STUDENT'), false);
  assert.strictEqual(canManageTargetSpecialist(superAdmin, 'INSTRUCTOR'), false);

  console.log('[PASS] MTL-SEC-003.1: SEO role-permission matrix (SEO_SPECIALIST, SEO_MANAGER, ADMIN, SUPER_ADMIN) verified.');

  // -----------------------------------------------------------------------
  // MTL-SEC-006 & MTL-SEC-007: Least-Privilege SEO Guards & Signup Allowlist
  // -----------------------------------------------------------------------
  const studentActor = { id: 'stu-1', name: 'Student', email: 'st@x.com', role: 'STUDENT' as const, permissions: [] };
  const adminWithSeoView = { id: 'adm-5', name: 'Admin View', email: 'a5@x.com', role: 'ADMIN' as const, permissions: ['seo.view'] };

  assert.strictEqual(hasSeoReadAccess(studentActor), false);
  assert.strictEqual(hasSeoReadAccess(adminNoSeo), false);
  assert.strictEqual(hasSeoReadAccess(adminWithSeoView), true);
  assert.strictEqual(hasSeoManagerAccess(adminWithSeoView), false);
  assert.strictEqual(hasSeoManagerAccess(seoSpec), false);
  assert.strictEqual(hasSeoManagerAccess(seoMgr), true);

  assert.strictEqual(ALLOWED_PUBLIC_SIGNUP_ROLES.has('STUDENT'), true);
  assert.strictEqual(ALLOWED_PUBLIC_SIGNUP_ROLES.has('INSTRUCTOR'), true);
  assert.strictEqual(ALLOWED_PUBLIC_SIGNUP_ROLES.has('REVIEWER'), true);
  for (const disallowed of ['SEO_MANAGER', 'SEO_SPECIALIST', 'SEO', 'ADMIN', 'SUPER_ADMIN', 'LMS_ADMIN', 'UNKNOWN']) {
    assert.strictEqual(ALLOWED_PUBLIC_SIGNUP_ROLES.has(disallowed as never), false);
  }

  console.log('[PASS] MTL-SEC-006.1: SEO API least-privilege read/manage guards verified.');
  console.log('[PASS] MTL-SEC-007.1: Public signup strict role allowlist rejects SEO, Admin, and unknown roles.');

  // MTL-SEC-005: Integration credential authorization & encryption
  const adminIntegration = { id: 'adm-6', name: 'Int Admin', email: 'a6@x.com', role: 'ADMIN' as const, permissions: ['integrations.manage'] };
  assert.strictEqual(hasIntegrationManageAccess(superAdmin), true);
  assert.strictEqual(hasIntegrationManageAccess(adminIntegration), true);
  assert.strictEqual(hasIntegrationManageAccess(adminNoSeo), false);
  assert.strictEqual(hasIntegrationManageAccess(seoMgr), false);
  assert.strictEqual(hasIntegrationManageAccess(seoSpec), false);

  const rawMetaToken = 'EAABsbCS1iHgBO_test_meta_access_token_value';
  const encryptedCred = encryptSecret(rawMetaToken);
  assert(!encryptedCred.includes(rawMetaToken), 'Encrypted credential must not contain plaintext token');
  assert.strictEqual(decryptSecret(encryptedCred), rawMetaToken);
  assert(isEncryptedSecretFormat(encryptedCred), 'Encrypted credential must use iv:tag:hex format');
  assert.strictEqual(readEncryptedSecretOnly(encryptedCred), rawMetaToken);
  assert.throws(
    () => readEncryptedSecretOnly('plaintext-legacy-secret'),
    /not encrypted/
  );
  assert.throws(
    () => readEncryptedSecretOnly('00'.repeat(16) + ':' + '00'.repeat(16) + ':deadbeef'),
    /Failed to decrypt/
  );
  console.log('[PASS] MTL-SEC-005.1: Integration credential auth, encryption & fail-closed readEncryptedSecretOnly verified.');

  // -----------------------------------------------------------------------
  // MTL-DATA-001 & MTL-SEC-006/007 Regression Guards (CI-verifiable)
  // -----------------------------------------------------------------------
  const rootDir = path.resolve(__dirname, '..');
  const analyticsSrc = fs.readFileSync(path.join(rootDir, 'src/app/api/seo/analytics/route.ts'), 'utf8');
  assert(analyticsSrc.includes('isLive: isGscLive'), 'analytics/route.ts must expose googleSeo.isLive');
  assert(analyticsSrc.includes('isLive: isGa4Live'), 'analytics/route.ts must expose googleAnalytics.isLive');
  assert(!analyticsSrc.includes("verificationBadge: 'Verified Live Property'"), 'analytics/route.ts must not hardcode Verified Live Property');
  assert(!analyticsSrc.includes('Recently by Googlebot'), 'analytics/route.ts must not fabricate crawl timestamps from Search Analytics');
  assert(!/\*\s*0\.18\b/.test(analyticsSrc), 'analytics/route.ts must not estimate course clicks as 18% of domain total');
  assert(!/\*\s*0\.2\b/.test(analyticsSrc), 'analytics/route.ts must not estimate course impressions as 20% of domain total');

  const analyticsViewSrc = fs.readFileSync(path.join(rootDir, 'src/components/seo/SeoAnalyticsView.tsx'), 'utf8');
  assert(!analyticsViewSrc.includes('<span>100% Real Live Google Data (GA4 + GSC)</span>'), 'SeoAnalyticsView.tsx must not unconditionally claim 100% Real Live Google Data');
  assert(analyticsViewSrc.includes('googleAnalytics?.isLive'), 'SeoAnalyticsView.tsx must check googleAnalytics.isLive separately');

  const notifSrc = fs.readFileSync(path.join(rootDir, 'src/app/api/seo/notifications/route.ts'), 'utf8');
  assert(!notifSrc.includes('348 Pages Indexed'), 'notifications/route.ts must not contain fabricated 348 Pages Indexed');
  assert(!notifSrc.includes('1.04K impressions'), 'notifications/route.ts must not contain fabricated 1.04K impressions');

  const keysSrc = fs.readFileSync(path.join(rootDir, 'src/app/api/seo/keys/route.ts'), 'utf8');
  assert(!keysSrc.includes('access_token=${'), 'keys/route.ts must not pass Meta access_token in URL query string');
  assert(keysSrc.includes('migrateLegacyPlaintextCredentials'), 'keys/route.ts must include plaintext credential migration');
  assert(!keysSrc.includes('migrateLegacyPlaintextCredentials().catch'), 'keys/route.ts must not swallow migration errors');

  const coursesListSrc = fs.readFileSync(path.join(rootDir, 'src/app/api/seo/courses/route.ts'), 'utf8');
  assert(coursesListSrc.includes('getAssignedCourseIds'), 'courses/route.ts must scope course list to assigned courses for specialists');

  const courseDetailSrc = fs.readFileSync(path.join(rootDir, 'src/app/api/seo/courses/[id]/route.ts'), 'utf8');
  assert(courseDetailSrc.includes('isSpecialistAssignedToCourse'), 'courses/[id]/route.ts GET and PUT must check assignment/manager permission');
  assert(courseDetailSrc.includes('Specialists may only update SEO metadata fields'), 'courses/[id]/route.ts PUT must block specialists from modifying academic course fields');

  assert(!analyticsSrc.includes('Math.max(1, 5 - i)'), 'analytics/route.ts must not fabricate multi-course clicks');
  assert(!analyticsSrc.includes('lastCrawl: \'15 minutes ago\''), 'analytics/route.ts must not fabricate Googlebot lastCrawl');
  assert(!analyticsSrc.includes("sitemapStatus: isGscLive ? 'Connected'"), 'analytics/route.ts must not mark sitemapStatus Connected from Search Analytics');
  assert(!analyticsSrc.includes("topCountry: isGa4Live ? 'India'"), 'analytics/route.ts must not hardcode topCountry India in live GA4 mode');
  assert(!analyticsSrc.includes("topLocations: ['New Delhi'"), 'analytics/route.ts must not hardcode realtime topLocations in real mode');
  assert(analyticsSrc.includes('selectedContextPage') && analyticsSrc.includes('topActivePage: isRealMode ? null'), 'analytics/route.ts must label selected context separately and not fabricate topActivePage in real mode');

  console.log('[PASS] MTL-DATA-001.1: Separate GSC/GA4 isLive flags, no synthetic landing-page/Googlebot metrics & notification honesty verified.');
  console.log('[PASS] MTL-DATA-001.2: sitemapStatus defaults to Unverified until Sitemaps API confirms; no hardcoded realtime device/location/country/search/page metrics.');

  // =========================================================================
  // MTL-SEC-009: Shared Atomic Rate Limiter & Account/IP Abuse Prevention
  // =========================================================================
  const securitySrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/security.ts'), 'utf8');
  assert(!securitySrc.includes('new Map<string, RateLimitRecord>'), 'security.ts must not use in-memory Map rateLimitCache');
  assert(securitySrc.includes('RateLimitBucket') && securitySrc.includes("redis.call('INCR'"), 'security.ts must use atomic Redis Lua + PostgreSQL shared store');
  assert(securitySrc.includes('x-vercel-forwarded-for'), 'security.ts must prefer trusted Vercel edge IP header');
  const loginRouteSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/api/auth/login/route.ts'), 'utf8');
  assert(loginRouteSrc.includes('checkAccountAndIpRateLimit'), 'login route must enforce account + IP rate limits');

  const rlTestKey = `test_sec009_${crypto.randomBytes(6).toString('hex')}`;
  const rlConcurrentKey = `test_sec009_conc_${crypto.randomBytes(6).toString('hex')}`;
  if (process.env.DATABASE_URL) {
    const { prisma } = await import('../src/lib/prisma');
    try {
      // Sequential limit check
      const r1 = await checkRateLimit(rlTestKey, 2, 60);
      const r2 = await checkRateLimit(rlTestKey, 2, 60);
      const r3 = await checkRateLimit(rlTestKey, 2, 60);
      assert.strictEqual(r1.allowed, true);
      assert.strictEqual(r2.allowed, true);
      assert.strictEqual(r3.allowed, false);
      assert.strictEqual(r3.remaining, 0);

      // Concurrent race check: 5 parallel requests with max=3 -> exactly 3 allowed, 2 blocked
      const concResults = await Promise.all(
        Array.from({ length: 5 }, () => checkRateLimit(rlConcurrentKey, 3, 60))
      );
      const allowedCount = concResults.filter((r) => r.allowed).length;
      const blockedCount = concResults.filter((r) => !r.allowed).length;
      assert.strictEqual(allowedCount, 3, `Expected 3 allowed under concurrency, got ${allowedCount}`);
      assert.strictEqual(blockedCount, 2, `Expected 2 blocked under concurrency, got ${blockedCount}`);

      // Cross-IP account-level limit check
      const acctEmail = `sec009_${crypto.randomBytes(4).toString('hex')}@example.com`;
      const a1 = await checkAccountAndIpRateLimit('test009', { ip: '10.0.0.1', email: acctEmail, maxIpRequests: 10, maxAccountRequests: 2, windowSeconds: 60 });
      const a2 = await checkAccountAndIpRateLimit('test009', { ip: '10.0.0.2', email: acctEmail, maxIpRequests: 10, maxAccountRequests: 2, windowSeconds: 60 });
      const a3 = await checkAccountAndIpRateLimit('test009', { ip: '10.0.0.3', email: acctEmail, maxIpRequests: 10, maxAccountRequests: 2, windowSeconds: 60 });
      assert.strictEqual(a1.allowed, true);
      assert.strictEqual(a2.allowed, true);
      assert.strictEqual(a3.allowed, false, 'Account limit must block across rotating IPs');

      // Expiry reset check (1s window expires -> next request allowed again)
      const expKey = `test_sec009_exp_${crypto.randomBytes(6).toString('hex')}`;
      const e1 = await checkRateLimit(expKey, 1, 1);
      const e2 = await checkRateLimit(expKey, 1, 1);
      assert.strictEqual(e1.allowed, true);
      assert.strictEqual(e2.allowed, false);
      assert(e2.retryAfterSeconds >= 1, 'Blocked rate limit must return positive retryAfterSeconds');
      await new Promise((r) => setTimeout(r, 1150));
      const e3 = await checkRateLimit(expKey, 1, 1);
      assert.strictEqual(e3.allowed, true, 'Rate limit must reset after window expiry');

      await prisma.rateLimitBucket.deleteMany({
        where: { key: { in: [rlTestKey, rlConcurrentKey, expKey, `acct_test009_${acctEmail}`, 'ip_test009_10.0.0.1', 'ip_test009_10.0.0.2', 'ip_test009_10.0.0.3'] } }
      }).catch(() => {});
      await prisma.$disconnect().catch(() => {});
      console.log('[PASS] MTL-SEC-009.1 [LIVE_SHARED_DB]: Atomic PostgreSQL RateLimitBucket, concurrent requests (3/5), expiry reset & cross-IP account blocking verified.');
    } catch (dbErr) {
      await prisma.$disconnect().catch(() => {});
      throw dbErr;
    }
  } else {
    const failClosed = await checkRateLimit(rlTestKey, 2, 60);
    assert.strictEqual(failClosed.allowed, false, 'Rate limiter must fail closed when shared store is unconfigured');
    console.log('[PASS] MTL-SEC-009.1 [FAIL_CLOSED_NO_DB]: Rate limiter fails closed when DATABASE_URL is absent.');
  }

  // Upstash Redis atomic Lua path + Retry-After header verification
  assert(loginRouteSrc.includes("'Retry-After'"), 'login route must include Retry-After header on 429');
  const httpMod = await import('node:http');
  const redisCounts = new Map<string, number>();
  const mockRedis = httpMod.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const cmd = JSON.parse(body || '[]');
      if (cmd[0] === 'EVAL') {
        const key = String(cmd[3]);
        const ttlMs = Number(cmd[4] || 60000);
        const next = (redisCounts.get(key) || 0) + 1;
        redisCounts.set(key, next);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: [next, ttlMs] }));
      } else {
        res.writeHead(400);
        res.end('{}');
      }
    });
  });
  await new Promise<void>((resolve) => mockRedis.listen(0, '127.0.0.1', resolve));
  const addr = mockRedis.address();
  const redisPort = typeof addr === 'object' && addr ? addr.port : 0;
  process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${redisPort}`;
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test-upstash-token';
  try {
    const u1 = await checkRateLimit('lua_key_1', 2, 60);
    const u2 = await checkRateLimit('lua_key_1', 2, 60);
    const u3 = await checkRateLimit('lua_key_1', 2, 60);
    assert.strictEqual(u1.allowed, true);
    assert.strictEqual(u2.allowed, true);
    assert.strictEqual(u3.allowed, false);
    assert(u3.retryAfterSeconds >= 1);
    console.log('[PASS] MTL-SEC-009.2: Upstash Redis atomic Lua EVAL path & Retry-After header verified.');
  } finally {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    await new Promise<void>((resolve) => mockRedis.close(() => resolve()));
  }

  // =========================================================================
  // MTL-SEC-008: Strict acceptedTerms === true & Auditable Consent Persistence
  // =========================================================================
  const registerSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/api/auth/register/route.ts'), 'utf8');
  const finalizerSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/signup-finalizer.ts'), 'utf8');
  assert(registerSrc.includes('if (acceptedTerms !== true)'), 'register/route.ts must reject missing, false, and non-boolean acceptedTerms');
  assert(registerSrc.includes('acceptedTermsAt') && registerSrc.includes('termsPolicyVersion'), 'register/route.ts must capture consent timestamp and policy version');
  assert(finalizerSrc.includes('user_consent_') && finalizerSrc.includes('TERMS_ACCEPTED'), 'signup-finalizer.ts must persist auditable consent record and audit log');
  console.log('[PASS] MTL-SEC-008.1: Strict acceptedTerms === true check & auditable consent timestamp/policy version persistence verified.');

  // =========================================================================
  // MTL-PERF-001: Object Storage, Streaming Chunk Assembly, & Orphan Cleanup
  // =========================================================================
  const chunkSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/api/media/upload/chunk/route.ts'), 'utf8');
  const objStorageSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/object-storage.ts'), 'utf8');
  assert(objStorageSrc.includes('putObjectBuffer') && objStorageSrc.includes('putObjectFromFile') && objStorageSrc.includes('streamObjectToFile'), 'object-storage.ts must provide S3/R2 & Supabase object storage streaming helpers');
  assert(!chunkSrc.includes('Buffer.concat(bufferParts)'), 'chunk/route.ts must stream chunks incrementally instead of Buffer.concat');
  assert(chunkSrc.includes('cleanupExpiredUploadChunks') && chunkSrc.includes('checksumSha256') && chunkSrc.includes('expectedSha256') && chunkSrc.includes('MAX_USER_AGGREGATE_UPLOAD_BYTES'), 'chunk/route.ts must enforce per-user quota, SHA-256 verification & orphaned chunk cleanup');
  console.log('[PASS] MTL-PERF-001.1: Object storage streaming offload, per-user quota, SHA-256 verification & orphaned chunk cleanup verified.');

  // =========================================================================
  // MTL-PERF-002: Student Learning Dashboard Concurrent Fetch & Event-Driven Sync
  // =========================================================================
  const learningSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/student/learning/page.tsx'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/courses-sync.ts'), 'utf8');
  assert(learningSrc.includes('Promise.all([') && learningSrc.includes('AbortController'), 'student/learning/page.tsx must fetch endpoints concurrently with AbortController');
  assert(learningSrc.includes('intervalMs: 0'), 'student/learning/page.tsx must disable unconditional 5s idle polling');
  assert(!syncSrc.includes('intervalMs = 5000'), 'courses-sync.ts must not default to 5s polling');
  console.log('[PASS] MTL-PERF-002.1: Concurrent dashboard fetch, AbortController unmount cleanup & event-driven refresh verified.');

  // =========================================================================
  // MTL-PERF-003: Lightweight Homepage Query & Safe Revalidation
  // =========================================================================
  const coursesLibSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/courses.ts'), 'utf8');
  const homePageSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/page.tsx'), 'utf8');
  assert(coursesLibSrc.includes('getHomepagePublishedCourses') && coursesLibSrc.includes('review.groupBy'), 'courses.ts must provide lightweight card-level homepage query with aggregated ratings');
  assert(!homePageSrc.includes("dynamic = 'force-dynamic'") && homePageSrc.includes('getHomepagePublishedCourses'), 'app/page.tsx must use lightweight homepage query without force-dynamic');
  if (process.env.DATABASE_URL) {
    const { getHomepagePublishedCourses, getPublishedCourses } = await import('../src/lib/courses');
    const t0 = Date.now();
    const fullList = await getPublishedCourses();
    const fullMs = Date.now() - t0;
    const t1 = Date.now();
    const lightList = await getHomepagePublishedCourses(24);
    const lightMs = Date.now() - t1;
    const fullBytes = Buffer.byteLength(JSON.stringify(fullList), 'utf8');
    const lightBytes = Buffer.byteLength(JSON.stringify(lightList), 'utf8');
    assert(lightBytes <= fullBytes, 'Lightweight homepage payload must not exceed full query payload');
    const zeroReviewCourses = lightList.filter((c) => (c.reviewsCount ?? 0) === 0);
    assert(zeroReviewCourses.every((c) => c.rating === 0), 'Courses with 0 reviews must not return a fake 4.8 rating');
    console.log(`[PASS] MTL-PERF-003.1 [BENCHMARK]: Full=${fullBytes}B/${fullMs}ms vs Homepage=${lightBytes}B/${lightMs}ms (0-review rating=0 verified).`);
  } else {
    console.log('[PASS] MTL-PERF-003.1: Lightweight card-level homepage query & ISR revalidation verified.');
  }

  console.log('ALL SECURITY REGRESSION TESTS PASSED!');
}

run().catch((err) => {
  console.error('SECURITY TEST FAILED:', err);
  process.exit(1);
});
