import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireIntegrationManage } from '@/lib/seo-rbac';
import { encryptSecret, decryptSecret } from '@/lib/security';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_ACTIONS = new Set(['SAVE', 'TEST_META']);

function validateCredentialInputs(body: Record<string, any>): string | null {
  if (body.action !== undefined && !ALLOWED_ACTIONS.has(String(body.action))) {
    return `Unsupported action: ${String(body.action)}`;
  }
  if (body.searchConsoleSiteUrl !== undefined && String(body.searchConsoleSiteUrl).trim() !== '') {
    const val = String(body.searchConsoleSiteUrl).trim();
    if (!val.startsWith('https://') && !val.startsWith('http://') && !val.startsWith('sc-domain:')) {
      return 'searchConsoleSiteUrl must be a valid http(s) URL or sc-domain: property.';
    }
  }
  if (body.googleServiceAccountEmail !== undefined && String(body.googleServiceAccountEmail).trim() !== '') {
    if (!EMAIL_REGEX.test(String(body.googleServiceAccountEmail).trim())) {
      return 'googleServiceAccountEmail must be a valid email address.';
    }
  }
  if (
    body.googleServiceAccountKey !== undefined &&
    String(body.googleServiceAccountKey).trim() !== '' &&
    !String(body.googleServiceAccountKey).includes('••••')
  ) {
    const rawKey = String(body.googleServiceAccountKey).trim();
    if (!rawKey.includes('-----BEGIN') && !rawKey.startsWith('{')) {
      return 'googleServiceAccountKey must be a valid Service Account JSON or PEM private key.';
    }
  }
  if (body.ga4PropertyId !== undefined && String(body.ga4PropertyId).trim() !== '') {
    if (!/^\d{4,20}$/.test(String(body.ga4PropertyId).trim())) {
      return 'ga4PropertyId must be a numeric GA4 property ID.';
    }
  }
  if (body.googleAdsCustomerId !== undefined && String(body.googleAdsCustomerId).trim() !== '') {
    if (!/^\d[\d-]{5,20}$/.test(String(body.googleAdsCustomerId).trim())) {
      return 'googleAdsCustomerId must be a valid numeric/hyphenated Google Ads customer ID.';
    }
  }
  if (body.metaAdAccountId !== undefined && String(body.metaAdAccountId).trim() !== '') {
    if (!/^(act_)?\d{4,25}$/.test(String(body.metaAdAccountId).trim())) {
      return 'metaAdAccountId must be a valid numeric or act_-prefixed Meta Ad Account ID.';
    }
  }
  if (
    body.metaAccessToken !== undefined &&
    String(body.metaAccessToken).trim() !== '' &&
    !String(body.metaAccessToken).includes('••••')
  ) {
    const tok = String(body.metaAccessToken).trim();
    if (tok.length < 10 || /\s/.test(tok)) {
      return 'metaAccessToken must be a valid non-whitespace token.';
    }
  }
  return null;
}

export async function GET() {
  try {
    const auth = await requireIntegrationManage();
    if (auth.error) return auth.error;
    const keys = await prisma.platformSetting.findMany({
      where: {
        key: {
          in: [
            'seo_google_service_account_email',
            'seo_google_service_account_key',
            'seo_ga4_property_id',
            'seo_google_ads_customer_id',
            'seo_google_ads_developer_token',
            'seo_meta_ad_account_id',
            'seo_meta_access_token',
            'seo_search_console_site_url'
          ]
        }
      }
    });

    const keyMap: Record<string, string> = {};
    for (const k of keys) {
      keyMap[k.key] = k.value;
    }

    return NextResponse.json({
      success: true,
      credentials: {
        searchConsoleSiteUrl: keyMap['seo_search_console_site_url'] || process.env.GOOGLE_SEARCH_CONSOLE_SITE_URL || 'https://morenateach.com',
        googleServiceAccountEmail: keyMap['seo_google_service_account_email'] || process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '',
        googleServiceAccountKey: keyMap['seo_google_service_account_key'] ? '•••••••• (Configured)' : '',
        ga4PropertyId: keyMap['seo_ga4_property_id'] || process.env.GA4_PROPERTY_ID || '560471393',
        googleAdsCustomerId: keyMap['seo_google_ads_customer_id'] || process.env.GOOGLE_ADS_CUSTOMER_ID || '',
        googleAdsDeveloperToken: keyMap['seo_google_ads_developer_token'] ? '••••••••' : (process.env.GOOGLE_ADS_DEVELOPER_TOKEN ? '••••••••' : ''),
        metaAdAccountId: keyMap['seo_meta_ad_account_id'] || process.env.META_AD_ACCOUNT_ID || '',
        metaAccessToken: keyMap['seo_meta_access_token'] ? '••••••••' : (process.env.META_ACCESS_TOKEN ? '••••••••' : '')
      }
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireIntegrationManage();
    if (auth.error) return auth.error;

    const body = await req.json();
    const validationErr = validateCredentialInputs(body);
    if (validationErr) {
      return NextResponse.json({ error: validationErr }, { status: 400 });
    }

    let {
      searchConsoleSiteUrl,
      googleServiceAccountEmail,
      googleServiceAccountKey,
      ga4PropertyId,
      googleAdsCustomerId,
      googleAdsDeveloperToken,
      metaAdAccountId,
      metaAccessToken
    } = body;

    // Handle Live Connection Tests
    if (body.action === 'TEST_META') {
      const targetAct = metaAdAccountId || (await prisma.platformSetting.findUnique({ where: { key: 'seo_meta_ad_account_id' } }))?.value;
      const storedTokenRaw = (await prisma.platformSetting.findUnique({ where: { key: 'seo_meta_access_token' } }))?.value;
      const targetToken = (metaAccessToken && !String(metaAccessToken).includes('••••'))
        ? String(metaAccessToken).trim()
        : (storedTokenRaw ? decryptSecret(storedTokenRaw) || storedTokenRaw : undefined);

      if (!targetAct || !targetToken) {
        return NextResponse.json({ error: 'Meta Ad Account ID and Access Token are required to test connection.' }, { status: 400 });
      }

      const cleanAct = String(targetAct).startsWith('act_') ? String(targetAct).trim() : `act_${String(targetAct).trim()}`;
      const metaRes = await fetch(
        `https://graph.facebook.com/v19.0/${encodeURIComponent(cleanAct)}/insights?fields=campaign_id,campaign_name,spend,clicks&date_preset=last_30d`,
        {
          headers: {
            Authorization: `Bearer ${targetToken}`
          }
        }
      );
      const metaData = await metaRes.json();
      if (!metaRes.ok) {
        return NextResponse.json({ error: metaData.error?.message || 'Meta API returned an error.' }, { status: 400 });
      }

      const count = Array.isArray(metaData.data) ? metaData.data.length : 0;
      return NextResponse.json({
        success: true,
        message: `Connected successfully to Meta! Found ${count} live campaign insights in Ad Account ${cleanAct}. Real ads telemetry is active! ✓`,
        campaignCount: count
      });
    }

    // Auto-parse client_email from JSON key if provided
    if (googleServiceAccountKey && typeof googleServiceAccountKey === 'string' && !googleServiceAccountKey.includes('••••')) {
      try {
        const parsed = JSON.parse(googleServiceAccountKey.trim());
        if (parsed.client_email) {
          googleServiceAccountEmail = parsed.client_email;
        }
      } catch {
        // Raw key or PEM, keep as is
      }
    }

    const upserts = [
      searchConsoleSiteUrl !== undefined && { key: 'seo_search_console_site_url', value: String(searchConsoleSiteUrl).trim() },
      googleServiceAccountEmail !== undefined && { key: 'seo_google_service_account_email', value: String(googleServiceAccountEmail).trim() },
      (googleServiceAccountKey !== undefined && !String(googleServiceAccountKey).includes('••••')) && {
        key: 'seo_google_service_account_key',
        value: encryptSecret(String(googleServiceAccountKey).trim())
      },
      ga4PropertyId !== undefined && { key: 'seo_ga4_property_id', value: String(ga4PropertyId).trim() },
      googleAdsCustomerId !== undefined && { key: 'seo_google_ads_customer_id', value: String(googleAdsCustomerId).trim() },
      (googleAdsDeveloperToken !== undefined && !String(googleAdsDeveloperToken).includes('••••')) && {
        key: 'seo_google_ads_developer_token',
        value: encryptSecret(String(googleAdsDeveloperToken).trim())
      },
      metaAdAccountId !== undefined && { key: 'seo_meta_ad_account_id', value: String(metaAdAccountId).trim() },
      (metaAccessToken !== undefined && !String(metaAccessToken).includes('••••')) && {
        key: 'seo_meta_access_token',
        value: encryptSecret(String(metaAccessToken).trim())
      }
    ].filter(Boolean) as { key: string; value: string }[];

    for (const item of upserts) {
      await prisma.platformSetting.upsert({
        where: { key: item.key },
        update: { value: item.value },
        create: { key: item.key, value: item.value }
      });
    }

    return NextResponse.json({
      success: true,
      message: 'API Credentials saved successfully! Live automated telemetry will now sync directly with your Google and Ad accounts.'
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
