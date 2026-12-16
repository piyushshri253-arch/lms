import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireSeoRead } from '@/lib/seo-rbac';
import { getGoogleServiceAccountToken } from '@/lib/google-search-console';
import { decryptSecret } from '@/lib/security';

export async function POST(req: NextRequest) {
  try {
    const auth = await requireSeoRead();
    if (auth.error) return auth.error;
    const actor = auth.actor;

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const { url, courseId, action = 'INSPECT' } = body;

    if (!url && !courseId) {
      return NextResponse.json({ error: 'URL or Course ID is required' }, { status: 400 });
    }

    // Resolve target URL and course
    let targetUrl = typeof url === 'string' ? url.trim() : '';
    let targetCourse: any = null;

    if (courseId) {
      targetCourse = await prisma.course.findFirst({
        where: { OR: [{ id: courseId }, { slug: courseId }] },
        select: { id: true, title: true, slug: true, seoTitle: true, seoDescription: true, updatedAt: true }
      });
      if (targetCourse && !targetUrl) {
        targetUrl = `https://morenateach.com/courses/${targetCourse.slug || targetCourse.id}`;
      }
    } else if (targetUrl.includes('/courses/')) {
      const slugOrId = targetUrl.split('/courses/')[1]?.split('?')[0]?.split('#')[0];
      if (slugOrId) {
        targetCourse = await prisma.course.findFirst({
          where: { OR: [{ slug: slugOrId }, { id: slugOrId }] },
          select: { id: true, title: true, slug: true, seoTitle: true, seoDescription: true, updatedAt: true }
        });
      }
    }

    if (!targetUrl.startsWith('http')) {
      targetUrl = `https://morenateach.com${targetUrl.startsWith('/') ? '' : '/'}${targetUrl}`;
    }

    // -------------------------------------------------------------
    // ACTION 1: REQUEST INDEXING (Submit Sitemap Ping & Record Attempt Honestly)
    // -------------------------------------------------------------
    if (action === 'REQUEST_INDEXING') {
      const cleanKey = `seo_index_request_${encodeURIComponent(targetUrl).slice(0, 100)}`;
      const now = new Date().toISOString();

      let pingOk = false;
      let pingStatus: number | null = null;
      let pingError: string | null = null;
      try {
        const pingRes = await fetch(
          `https://www.google.com/ping?sitemap=${encodeURIComponent('https://morenateach.com/sitemap.xml')}`,
          { method: 'GET' }
        );
        pingStatus = pingRes.status;
        pingOk = pingRes.ok;
      } catch (err: any) {
        pingError = err?.message || 'Sitemap ping request failed.';
      }

      const submissionRecord = {
        url: targetUrl,
        requestedAt: now,
        requestedBy: actor.id,
        status: pingOk ? 'SITEMAP_PING_SUBMITTED' : 'PING_FAILED',
        pingStatus,
        pingOk,
        verifiedIndexed: null
      };

      await prisma.platformSetting.upsert({
        where: { key: cleanKey },
        update: { value: JSON.stringify(submissionRecord) },
        create: { key: cleanKey, value: JSON.stringify(submissionRecord) }
      });

      return NextResponse.json({
        success: pingOk,
        action: 'REQUEST_INDEXING',
        source: 'SITEMAP_PING',
        url: targetUrl,
        submittedAt: now,
        status: submissionRecord.status,
        pingStatus,
        indexed: null,
        verified: false,
        message: pingOk
          ? `Sitemap ping submitted for ${targetUrl} (HTTP ${pingStatus}). Indexing outcome is not yet verified by Google Search Console.`
          : `Failed to submit sitemap ping for ${targetUrl}: ${pingError || `HTTP ${pingStatus}`}`
      }, { status: pingOk ? 200 : 502 });
    }

    // -------------------------------------------------------------
    // ACTION 2: INSPECT URL (Official Google Search Console URL Inspection API)
    // -------------------------------------------------------------
    const keys = await prisma.platformSetting.findMany({
      where: {
        key: {
          in: [
            'seo_google_service_account_email',
            'seo_google_service_account_key',
            'seo_search_console_site_url'
          ]
        }
      }
    });
    const keyMap: Record<string, string> = {};
    for (const k of keys) {
      keyMap[k.key] = k.value;
    }

    const siteUrl =
      keyMap['seo_search_console_site_url'] ||
      process.env.GOOGLE_SEARCH_CONSOLE_SITE_URL ||
      'https://morenateach.com';
    const clientEmail =
      keyMap['seo_google_service_account_email'] ||
      process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ||
      '';
    const rawPrivateKey = keyMap['seo_google_service_account_key']
      ? decryptSecret(keyMap['seo_google_service_account_key']) || keyMap['seo_google_service_account_key']
      : process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '';
    const privateKey = rawPrivateKey.replace(/\\n/g, '\n').trim();

    if (!clientEmail || !privateKey) {
      return NextResponse.json(
        {
          success: false,
          available: false,
          source: 'GOOGLE_SEARCH_CONSOLE_API',
          url: targetUrl,
          verdict: 'UNAVAILABLE',
          status: 'UNAVAILABLE',
          inspectedAt: new Date().toISOString(),
          error:
            'Google Search Console URL Inspection API credentials are not configured. Live inspection is unavailable.'
        },
        { status: 503 }
      );
    }

    const accessToken = await getGoogleServiceAccountToken(clientEmail, privateKey, [
      'https://www.googleapis.com/auth/webmasters.readonly'
    ]);

    if (!accessToken) {
      return NextResponse.json(
        {
          success: false,
          available: false,
          source: 'GOOGLE_SEARCH_CONSOLE_API',
          url: targetUrl,
          verdict: 'UNAVAILABLE',
          status: 'ERROR',
          inspectedAt: new Date().toISOString(),
          error: 'Failed to authenticate with Google Search Console API.'
        },
        { status: 502 }
      );
    }

    const gscRes = await fetch('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        inspectionUrl: targetUrl,
        siteUrl
      })
    });

    if (!gscRes.ok) {
      const errDetail = await gscRes.text().catch(() => '');
      return NextResponse.json(
        {
          success: false,
          available: false,
          source: 'GOOGLE_SEARCH_CONSOLE_API',
          url: targetUrl,
          verdict: 'UNAVAILABLE',
          status: 'ERROR',
          upstreamStatus: gscRes.status,
          inspectedAt: new Date().toISOString(),
          error: `Google Search Console API returned HTTP ${gscRes.status}${errDetail ? `: ${errDetail.slice(0, 200)}` : ''}`
        },
        { status: 502 }
      );
    }

    const gscData = await gscRes.json();
    const indexStatus = gscData?.inspectionResult?.indexStatusResult || {};
    const mobileStatus = gscData?.inspectionResult?.mobileUsabilityResult || {};
    const richStatus = gscData?.inspectionResult?.richResultsResult || {};

    return NextResponse.json({
      success: true,
      available: true,
      source: 'GOOGLE_SEARCH_CONSOLE_API',
      inspectedAt: new Date().toISOString(),
      inspection: {
        url: targetUrl,
        verdict: indexStatus.verdict || 'VERDICT_UNSPECIFIED',
        status: indexStatus.coverageState || 'Unknown',
        coverageState: indexStatus.coverageState || 'Unknown',
        indexingState: indexStatus.indexingState || 'INDEXING_STATE_UNSPECIFIED',
        indexable: indexStatus.verdict === 'PASS',
        lastCrawl: indexStatus.lastCrawlTime || null,
        crawledAs: indexStatus.crawledAs || null,
        crawlAllowed: indexStatus.robotsTxtState || null,
        pageFetch: indexStatus.pageFetchState || null,
        indexingAllowed: indexStatus.indexingState || null,
        userCanonical: indexStatus.userCanonical || null,
        googleCanonical: indexStatus.googleCanonical || null,
        mobileUsability: mobileStatus.verdict || null,
        richResults: Array.isArray(richStatus.detectedItems)
          ? richStatus.detectedItems.map((d: any) => d.richResultType).filter(Boolean)
          : []
      }
    });
  } catch (err: any) {
    console.error('[SEO Inspect Error]:', err);
    return NextResponse.json(
      {
        success: false,
        available: false,
        source: 'GOOGLE_SEARCH_CONSOLE_API',
        status: 'ERROR',
        error: err.message || 'Inspection failed'
      },
      { status: 500 }
    );
  }
}
