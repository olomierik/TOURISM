import type { MetadataRoute } from 'next';

import { getPathname } from '@/i18n/navigation';
import { locales } from '@/i18n/routing';
import { siteUrl, allowIndexing } from '@/lib/seo';

/**
 * Mirrors the sections declared in app/sitemap.ts.
 *
 * Two hand-kept lists, and the comment above was true right up until it was
 * not: whenToGo was added to the sitemap generator and not here, so twelve
 * month pages per locale existed, were crawlable, and were advertised to
 * nobody. An assertion now checks the two agree.
 */
const SITEMAP_SECTIONS = [
  'static',
  'destinations',
  'categories',
  'combinations',
  'businesses',
  'packages',
  'guides',
  'when-to-go',
  'wildlife',
  'safari-tours',
  'blog',
] as const;

/**
 * Crawlers that read a page in order to answer a question and cite the source.
 *
 * These are the ones worth courting: they send referral traffic back. Listed
 * explicitly rather than relying on the wildcard so the intent is legible, and
 * so a future tightening of the `*` rule cannot silently lock them out.
 */
const ANSWER_ENGINE_BOTS = [
  'OAI-SearchBot', // ChatGPT search results
  'ChatGPT-User', // a user asking ChatGPT to open a link
  'PerplexityBot',
  'Perplexity-User',
  'Claude-SearchBot',
  'Claude-User',
  'Applebot', // Siri and Spotlight suggestions
];

/**
 * Crawlers that collect text to train models. They return no traffic.
 *
 * Allowed by default: appearing in a model's world knowledge is worth more to a
 * young travel directory than the content is worth withholding, and the guides
 * are written to be quoted. Move any of these to `disallow` to opt out — the
 * decision is commercial, not technical, which is why they are named separately
 * rather than folded into the block above.
 */
const TRAINING_BOTS = ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'meta-externalagent'];

/**
 * Crawlers that return nothing at all: SEO-tool indexes and scrapers.
 *
 * They are neither search engines nor answer engines, they send no visitors,
 * and they crawl hard. Every page they fetch that is not already cached is
 * rendered by a server function, and the host bills that render. Nobody on this
 * project uses their dashboards, so they are turned away entirely. Bytespider
 * (ByteDance) sits here rather than with TRAINING_BOTS because it is the one
 * known for crawling volume out of all proportion to anything it returns.
 */
const NO_VALUE_BOTS = [
  'AhrefsBot',
  'SemrushBot',
  'MJ12bot',
  'DotBot',
  'BLEXBot',
  'DataForSeoBot',
  'Barkrowler',
  'SeekportBot',
  'serpstatbot',
  'ImagesiftBot',
  'Bytespider',
];

const PRIVATE_PATHS = ['/api/', '/admin/', '/dashboard/', '/account/', '/login', '/register'];

/**
 * The private and transactional pages in every locale's spelling.
 *
 * PRIVATE_PATHS above only ever named the English URLs, so /de/anmelden,
 * /fr/compte and every other locale's sign-in, account and dashboard pages
 * were open to crawlers — and each is a server render, because it reads the
 * visitor's cookies. On 30 November /de/anmelden alone was 45 requests in an
 * hour, three quarters of them running the server function.
 *
 * The claim page exists once per listing per locale (thousands of URLs), is
 * noindex,nofollow, and was being crawled one listing every few seconds.
 * Its slug becomes the `*` wildcard.
 */
function localizedPrivatePaths(): string[] {
  const paths: string[] = [];
  for (const locale of locales) {
    for (const href of ['/login', '/register', '/account', '/dashboard', '/admin'] as const) {
      paths.push(getPathname({ href, locale }));
    }
    const claim = getPathname({
      href: { pathname: '/business/[slug]/claim', params: { slug: 'SLUG' } },
      locale,
    });
    paths.push(claim.replace('SLUG', '*'));
  }
  return paths;
}

/**
 * Pages whose every query-string variant is a server render and none an
 * indexable page.
 *
 * /directory takes fourteen filters and /packages twelve, in every locale,
 * so the combinations are effectively unbounded. Each one is marked
 * noindex,follow (directory) or canonicalised to the bare page (packages), but
 * noindex does not stop a crawler from fetching the URL: it has to fetch it to
 * read the tag. So bots walked the filter links forever, each URL a fresh
 * function render on the host's meter, for pages that were never going to be
 * indexed. The bare /directory and /packages stay crawlable, and every listing
 * and package is in the sitemap, so nothing reachable is lost.
 *
 * /search and /compare are noindex whatever their query, so they are closed
 * outright. `$` ends the match, so a future route that merely starts with the
 * same letters is not caught.
 */
function crawlTrapPaths(): string[] {
  const paths: string[] = [];
  for (const locale of locales) {
    for (const href of ['/directory', '/packages'] as const) {
      paths.push(`${getPathname({ href, locale })}?`);
    }
    for (const href of ['/search', '/compare'] as const) {
      const path = getPathname({ href, locale });
      paths.push(`${path}$`, `${path}?`);
    }
  }
  return [...new Set(paths)];
}

export default function robots(): MetadataRoute.Robots {
  if (!allowIndexing) {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }

  // A crawler obeys only the most specific group that names it, so every group
  // repeats the full disallow list rather than inheriting it from `*`.
  const disallow = [...new Set([...PRIVATE_PATHS, ...localizedPrivatePaths(), ...crawlTrapPaths()])];

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow,
      },
      {
        userAgent: ANSWER_ENGINE_BOTS,
        allow: '/',
        disallow,
      },
      {
        userAgent: TRAINING_BOTS,
        allow: '/',
        disallow,
      },
      {
        userAgent: NO_VALUE_BOTS,
        disallow: '/',
      },
    ],
    // Each section is listed individually. Next's generateSitemaps produces
    // /sitemap/{section}.xml but does NOT create an index at /sitemap.xml, so
    // pointing at that single URL would advertise a 404. Multiple Sitemap
    // directives are valid and give Search Console per-section indexing reports.
    sitemap: SITEMAP_SECTIONS.map((s) => `${siteUrl}/sitemap/${s}.xml`),
    host: siteUrl,
  };
}
