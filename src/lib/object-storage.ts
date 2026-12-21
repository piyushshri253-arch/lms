import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface ObjectStorageConfig {
  provider: 's3' | 'supabase';
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  serviceRoleKey?: string;
  publicBaseUrl?: string;
}

export function getObjectStorageConfig(): ObjectStorageConfig | null {
  // 1. S3 / Cloudflare R2 configuration
  const s3Endpoint =
    process.env.S3_ENDPOINT?.trim() ||
    (process.env.R2_ACCOUNT_ID?.trim()
      ? `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`
      : '');
  const s3Bucket = process.env.S3_BUCKET?.trim() || process.env.R2_BUCKET?.trim();
  const s3AccessKey = process.env.S3_ACCESS_KEY_ID?.trim() || process.env.R2_ACCESS_KEY_ID?.trim();
  const s3SecretKey = process.env.S3_SECRET_ACCESS_KEY?.trim() || process.env.R2_SECRET_ACCESS_KEY?.trim();

  if (s3Endpoint && s3Bucket && s3AccessKey && s3SecretKey) {
    return {
      provider: 's3',
      endpoint: s3Endpoint.replace(/\/$/, ''),
      bucket: s3Bucket,
      region: process.env.S3_REGION?.trim() || 'auto',
      accessKeyId: s3AccessKey,
      secretAccessKey: s3SecretKey,
      publicBaseUrl: process.env.S3_PUBLIC_BASE_URL?.trim()?.replace(/\/$/, '')
    };
  }

  // 2. Supabase Storage fallback when configured
  const supaUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const supaKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (supaUrl && supaKey) {
    return {
      provider: 'supabase',
      endpoint: supaUrl.replace(/\/$/, ''),
      bucket: process.env.SUPABASE_MEDIA_BUCKET?.trim() || 'course-media',
      region: 'auto',
      serviceRoleKey: supaKey
    };
  }

  return null;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function signS3Request(
  cfg: ObjectStorageConfig,
  method: string,
  objectKey: string,
  payloadHash: string,
  contentType?: string
): { url: string; headers: Record<string, string> } {
  const parsed = new URL(cfg.endpoint);
  const cleanKey = objectKey.replace(/^\/+/, '');
  const canonicalUri = `/${cfg.bucket}/${cleanKey.split('/').map(encodeURIComponent).join('/')}`;
  const url = `${cfg.endpoint}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const host = parsed.host;

  const headers: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate
  };
  if (contentType) {
    headers['content-type'] = contentType;
  }

  const sortedHeaderKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');

  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    crypto.createHash('sha256').update(canonicalRequest).digest('hex')
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, cfg.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url,
    headers: {
      ...headers,
      Authorization: authorization
    }
  };
}

export async function putObjectBuffer(
  objectKey: string,
  body: Buffer,
  contentType = 'application/octet-stream'
): Promise<{ key: string; publicUrl?: string } | null> {
  const cfg = getObjectStorageConfig();
  if (!cfg) return null;

  const cleanKey = objectKey.replace(/^\/+/, '');
  if (cfg.provider === 's3') {
    const payloadHash = crypto.createHash('sha256').update(body).digest('hex');
    const signed = signS3Request(cfg, 'PUT', cleanKey, payloadHash, contentType);
    const res = await fetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(body)
    });
    if (!res.ok) {
      throw new Error(`Object storage PUT failed (${res.status})`);
    }
    return {
      key: cleanKey,
      publicUrl: cfg.publicBaseUrl ? `${cfg.publicBaseUrl}/${cleanKey}` : undefined
    };
  }

  const encodedKey = cleanKey.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`${cfg.endpoint}/storage/v1/object/${cfg.bucket}/${encodedKey}`, {
    method: 'POST',
    headers: {
      apikey: cfg.serviceRoleKey!,
      Authorization: `Bearer ${cfg.serviceRoleKey!}`,
      'Content-Type': contentType,
      'x-upsert': 'true'
    },
    body: new Uint8Array(body)
  });
  if (!res.ok) {
    throw new Error(`Supabase Storage upload failed (${res.status})`);
  }
  return {
    key: cleanKey,
    publicUrl: `${cfg.endpoint}/storage/v1/object/public/${cfg.bucket}/${encodedKey}`
  };
}

export async function putObjectFromFile(
  objectKey: string,
  filePath: string,
  contentType = 'application/octet-stream'
): Promise<{ key: string; publicUrl?: string } | null> {
  const cfg = getObjectStorageConfig();
  if (!cfg) return null;

  if (cfg.provider === 's3') {
    const hash = crypto.createHash('sha256');
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(filePath);
      rs.on('data', (chunk) => hash.update(chunk));
      rs.on('end', () => resolve());
      rs.on('error', reject);
    });
    const payloadHash = hash.digest('hex');
    const cleanKey = objectKey.replace(/^\/+/, '');
    const signed = signS3Request(cfg, 'PUT', cleanKey, payloadHash, contentType);
    const stream = fs.createReadStream(filePath);
    const res = await fetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: stream as unknown as BodyInit,
      // @ts-expect-error Node fetch requires duplex for Readable streams
      duplex: 'half'
    });
    if (!res.ok) {
      throw new Error(`Object storage stream PUT failed (${res.status})`);
    }
    return {
      key: cleanKey,
      publicUrl: cfg.publicBaseUrl ? `${cfg.publicBaseUrl}/${cleanKey}` : undefined
    };
  }

  const stream = fs.createReadStream(filePath);
  const cleanKey = objectKey.replace(/^\/+/, '');
  const encodedKey = cleanKey.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`${cfg.endpoint}/storage/v1/object/${cfg.bucket}/${encodedKey}`, {
    method: 'POST',
    headers: {
      apikey: cfg.serviceRoleKey!,
      Authorization: `Bearer ${cfg.serviceRoleKey!}`,
      'Content-Type': contentType,
      'x-upsert': 'true'
    },
    body: stream as unknown as BodyInit,
    // @ts-expect-error Node fetch requires duplex for Readable streams
    duplex: 'half'
  });
  if (!res.ok) {
    throw new Error(`Supabase Storage stream upload failed (${res.status})`);
  }
  return {
    key: cleanKey,
    publicUrl: `${cfg.endpoint}/storage/v1/object/public/${cfg.bucket}/${encodedKey}`
  };
}

export async function streamObjectToFile(objectKey: string, destPath: string): Promise<boolean> {
  const cfg = getObjectStorageConfig();
  if (!cfg) return false;

  const cleanKey = objectKey.replace(/^\/+/, '');
  let res: Response;
  if (cfg.provider === 's3') {
    const emptyHash = crypto.createHash('sha256').update('').digest('hex');
    const signed = signS3Request(cfg, 'GET', cleanKey, emptyHash);
    res = await fetch(signed.url, { method: 'GET', headers: signed.headers });
  } else {
    const encodedKey = cleanKey.split('/').map(encodeURIComponent).join('/');
    res = await fetch(`${cfg.endpoint}/storage/v1/object/${cfg.bucket}/${encodedKey}`, {
      method: 'GET',
      headers: {
        apikey: cfg.serviceRoleKey!,
        Authorization: `Bearer ${cfg.serviceRoleKey!}`
      }
    });
  }

  if (!res.ok || !res.body) return false;
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(destPath));
  return true;
}

export async function getObjectBuffer(objectKey: string): Promise<Buffer | null> {
  const cfg = getObjectStorageConfig();
  if (!cfg) return null;

  const cleanKey = objectKey.replace(/^\/+/, '');
  if (cfg.provider === 's3') {
    const emptyHash = crypto.createHash('sha256').update('').digest('hex');
    const signed = signS3Request(cfg, 'GET', cleanKey, emptyHash);
    const res = await fetch(signed.url, { method: 'GET', headers: signed.headers });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  }

  const encodedKey = cleanKey.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`${cfg.endpoint}/storage/v1/object/${cfg.bucket}/${encodedKey}`, {
    method: 'GET',
    headers: {
      apikey: cfg.serviceRoleKey!,
      Authorization: `Bearer ${cfg.serviceRoleKey!}`
    }
  });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteObjectKey(objectKey: string): Promise<void> {
  const cfg = getObjectStorageConfig();
  if (!cfg) return;

  const cleanKey = objectKey.replace(/^\/+/, '');
  try {
    if (cfg.provider === 's3') {
      const emptyHash = crypto.createHash('sha256').update('').digest('hex');
      const signed = signS3Request(cfg, 'DELETE', cleanKey, emptyHash);
      await fetch(signed.url, { method: 'DELETE', headers: signed.headers }).catch(() => {});
      return;
    }

    const encodedKey = cleanKey.split('/').map(encodeURIComponent).join('/');
    await fetch(`${cfg.endpoint}/storage/v1/object/${cfg.bucket}`, {
      method: 'DELETE',
      headers: {
        apikey: cfg.serviceRoleKey!,
        Authorization: `Bearer ${cfg.serviceRoleKey!}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prefixes: [encodedKey] })
    }).catch(() => {});
  } catch {}
}
