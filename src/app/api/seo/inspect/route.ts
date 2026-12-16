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

    // Load Google Search Console credentials (encrypted in PlatformSetting or env)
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

    // -------------------------------------------------------------
    // ACTION 1: REQUEST INDEXING (Official Search Console Sitemaps API)
    // -------------------------------------------------------------
    if (action === 'REQUEST_INDEXING') {
      const cleanKey = `seo_index_request_${encodeURIComponent(targetUrl).slice(0, 100)}`;
      const now = new Date().toISOString();
      const sitemapUrl = `${siteUrl.replace(/\/$/, '')}/sitemap.xml`;

      if (!clientEmail || !privateKey) {
        return NextResponse.json(
          {
            success: false,
            available: false,
            action: 'REQUEST_INDEXING',
            source: 'GOOGLE_SEARCH_CONSOLE_SITEMAPS_API',
            url: targetUrl,
            submittedAt: now,
            status: 'UNAVAILABLE',
            indexed: null,
            verified: false,
            error:
              'Google Search Console API credentials are not configured. Sitemap submission is unavailable.'
          },
          { status: 503 }
        );
      }

      const writeToken = await getGoogleServiceAccountToken(clientEmail, privateKey, [
        'https://www.googleapis.com/auth/webmasters'
      ]);
      if (!writeToken) {
        return NextResponse.json(
          {
            success: false,
            available: false,
            action: 'REQUEST_INDEXING',
            source: 'GOOGLE_SEARCH_CONSOLE_SITEMAPS_API',
            url: targetUrl,
            submittedAt: now,
            status: 'ERROR',
            indexed: null,
            verified: false,
            error: 'Failed to authenticate with Google Search Console Sitemaps API.'
          },
          { status: 502 }
        );
      }

      const gscSitemapEndpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
        siteUrl
      )}/sitemaps/${encodeURIComponent(sitemapUrl)}`;

      let submitOk = false;
      let submitStatus: number | null = null;
      let submitError: string | null = null;
      try {
        const submitRes = await fetch(gscSitemapEndpoint, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${writeToken}` }
        });
        submitStatus = submitRes.status;
        submitOk = submitRes.ok;
        if (!submitRes.ok) {
          submitError = (await submitRes.text().catch(() => '')).slice(0, 200);
        }
      } catch (err: any) {
        submitError = err?.message || 'Search Console sitemap submission failed.';
      }

      const submissionRecord = {
        url: targetUrl,
        sitemapUrl,
        requestedAt: now,
        requestedBy: actor.id,
        status: submitOk ? 'SITEMAP_SUBMITTED' : 'SUBMISSION_FAILED',
        upstreamStatus: submitStatus,
        verifiedIndexed: null
      };

      await prisma.platformSetting.upsert({
        where: { key: cleanKey },
        update: { value: JSON.stringify(submissionRecord) },
        create: { key: cleanKey, value: JSON.stringify(submissionRecord) }
      });

      return NextResponse.json(
        {
          success: submitOk,
          available: true,
          action: 'REQUEST_INDEXING',
          source: 'GOOGLE_SEARCH_CONSOLE_SITEMAPS_API',
          url: targetUrl,
          sitemapUrl,
          submittedAt: now,
          status: submissionRecord.status,
          upstreamStatus: submitStatus,
          indexed: null,
          verified: false,
          message: submitOk
            ? `Sitemap ${sitemapUrl} submitted to Google Search Console (HTTP ${submitStatus}). Indexing outcome is pending Google processing.`
            : `Google Search Console Sitemaps API returned HTTP ${submitStatus}${submitError ? `: ${submitError}` : ''}`
        },
        { status: submitOk ? 200 : 502 }
      );
    }

    // -------------------------------------------------------------
    // ACTION 2: INSPECT URL (Official Google Search Console URL Inspection API)
    // -------------------------------------------------------------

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
