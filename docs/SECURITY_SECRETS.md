# Secrets Management & Rotation (`MTL-SEC-004`)

Production deployments **fail closed** if required cryptographic secrets are missing or blank.

## Required Environment Variables

| Variable | Purpose | Requirement |
| --- | --- | --- |
| `JWT_SECRET` | Signs & verifies LMS/Sales/Reviewer session JWTs and Google OAuth state tokens (`HS256`). | Required in production (`>= 32` bytes random entropy). |
| `MEDIA_SIGNING_SECRET` | Independent HMAC-SHA256 key for short-lived `st_token` protected media URLs (`/uploads/videos/*`). | Required in production (`>= 32` bytes random entropy, distinct from `JWT_SECRET`). |
| `ENCRYPTION_SECRET` | Independent AES-256-GCM key derivation for stored credentials (does not fall back to `JWT_SECRET`). | Required in production (`>= 32` bytes random entropy, distinct from `JWT_SECRET` and `MEDIA_SIGNING_SECRET`). |
| `ENCRYPTION_SECRET_PREVIOUS` | Optional previous key used only during `ENCRYPTION_SECRET` key rotation to decrypt older ciphertexts. | Optional, temporary during rotation. |

## Generating High-Entropy Secrets

```bash
openssl rand -hex 32
```

## Secret Rotation

1. **`JWT_SECRET` Rotation:** Replace `JWT_SECRET` in the hosting environment and redeploy. All existing session cookies and OAuth state tokens are immediately invalidated; users re-authenticate cleanly.
2. **`MEDIA_SIGNING_SECRET` Rotation:** Replace `MEDIA_SIGNING_SECRET` and redeploy. All previously issued `st_token` media URLs are immediately rejected with `403`; active players automatically request a fresh token from `/api/lessons/[id]/stream`.
3. **`ENCRYPTION_SECRET` Rotation:** Set `ENCRYPTION_SECRET_PREVIOUS` to the old value, set `ENCRYPTION_SECRET` to the new value, re-encrypt stored secrets if needed, and then remove `ENCRYPTION_SECRET_PREVIOUS`.
