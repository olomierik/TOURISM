import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

const nextConfig: NextConfig = {
  output: 'standalone',
  // Version-skew protection. Netlify gives every deploy a DEPLOY_ID at build
  // time; with it set, a tab still showing the previous deploy is reloaded on
  // its next click instead of calling server actions that no longer exist
  // ("Failed to find Server Action", POST /contact, 22 Nov 2026). Unset
  // locally, where there is only ever one build.
  deploymentId: process.env.DEPLOY_ID || undefined,
  images: {
    // Travel is photo-heavy — modern formats materially affect Core Web Vitals,
    // which in turn affect search ranking on the pages that earn revenue.
    formats: ['image/avif', 'image/webp'],
    // Third-party photographs change rarely and every cache miss is a round trip
    // to an operator's own server, which on an African hosting plan can be slow.
    // 31 days of edge cache turns that into one fetch per image per month.
    minimumCacheTTL: 2_678_400,
    // Trimmed from the defaults. Each extra width multiplies the optimizer work
    // and the cache footprint across 1,300 listings, and nothing here is
    // displayed above 1200px.
    deviceSizes: [360, 640, 828, 1080, 1200, 1920],
    imageSizes: [64, 128, 256, 384],
    // Card thumbnails are served at 60 rather than the default 75. On a
    // photograph displayed at 400px wide the difference is not visible, and it
    // is roughly a quarter fewer bytes across seventeen images on a listing
    // page — which on a Tanzanian mobile connection is the difference that
    // matters, not the HTML.
    // 65 and 70 are design.md §5.3's range ("Format AVIF then WebP; quality
    // 65–70"). Next 16 refuses any quality not listed here and falls back
    // silently apart from a dev warning, so a component asking for 65 was
    // being served something else. 60 and 75 stay for the surfaces Phases 6-8
    // have not reached yet.
    qualities: [60, 65, 70, 75],
    remotePatterns: [
      // Supabase Storage (business galleries, guide covers) — added in Phase 1.
      { protocol: 'https', hostname: '*.supabase.co', pathname: '/storage/v1/object/public/**' },
      // Unsplash is used for demo seed imagery only; drops out when real media lands.
      { protocol: 'https', hostname: 'images.unsplash.com' },
      // Google-hosted photographs on listings imported from Maps. next/image
      // refuses any host not named here, so without these entries all 2,500
      // references 400 and every imported listing renders imageless — with the
      // rows sitting in the database looking perfectly fine.
      //
      // Referenced, never copied: the photographs belong to whoever uploaded
      // them and Maps' terms restrict storing Places content, so the file stays
      // where it is and these listings lose their images the day we drop the
      // rows. Google rotates these URLs, so some will decay; that is the trade
      // for not re-hosting someone else's pictures.
      { protocol: 'https', hostname: 'lh3.googleusercontent.com' },
      { protocol: 'https', hostname: 'lh4.googleusercontent.com' },
      { protocol: 'https', hostname: 'lh5.googleusercontent.com' },
      { protocol: 'https', hostname: 'lh6.googleusercontent.com' },
      { protocol: 'https', hostname: 'streetviewpixels-pa.googleapis.com' },
      // Any HTTPS host, for operator photographs served from the operator's own
      // site. Listings seeded from the licensing registers are not on Google
      // Maps, and their cover comes from their website's og:image — which lives
      // on several hundred different domains, one per operator. Enumerating them
      // would mean a deploy every time a listing is added.
      //
      // The cost is a known one: an open optimizer can be pointed at any image
      // on the internet by anyone who guesses the URL format, and the bandwidth
      // is billed here. It is bounded by `minimumCacheTTL` and by only ever
      // being reachable through /_next/image, and it is the trade a directory of
      // third-party businesses makes to show their pictures at all. Narrow this
      // to a host list the day that stops being worth it.
      { protocol: 'https', hostname: '**' },
    ],
  },
  experimental: {
    optimizePackageImports: ['lucide-react'],
    // Eight pages in flight per worker, times the two or three workers a CI
    // container gets, is roughly 250 Supabase reads outstanding at once — a
    // destination page alone awaits eleven. That is what exhausted the
    // connection pool and killed the Railway and Netlify builds: not slow
    // queries (the same query by hand answers in 600ms) but too many of them
    // at the same instant.
    //
    // Two keeps the build within what one Supabase instance will serve while
    // still using every worker. It makes the build longer per page and far
    // shorter overall, because nothing is spent on the 60-second timeouts and
    // three retries that the saturated pool was causing.
    staticGenerationMaxConcurrency: 2,
  },
  // The offline worker is no longer a route (it was /serwist/[path], which on
  // Netlify ran esbuild on every request and then failed because app/sw.ts is
  // not in the function bundle). scripts/build-sw.mjs writes it to public/sw.js
  // after the build, so no function carries esbuild or the worker source.
  //
  // The key is a picomatch glob, so the brackets of a dynamic segment have to
  // be backslash-escaped: an unescaped '[locale]' silently becomes a character
  // class matching single letters — a key that matches nothing, with no error.
  outputFileTracingIncludes: {
    // Blog posts are Markdown read from disk (lib/blog/posts.ts). Published
    // ones prerender at build; a draft renders on demand on previews, inside
    // a function that must carry the files. Also the feed and the sitemap.
    '/\\[locale\\]/blog/*': ['./content/blog/**/*'],
    '/\\[locale\\]/blog/category/*': ['./content/blog/**/*'],
    '/\\[locale\\]/authors/*': ['./content/blog/**/*'],
    '/\\[locale\\]/blog': ['./content/blog/**/*'],
    '/blog/rss.xml': ['./content/blog/**/*'],
    // Hand-written page supplements (lib/content/supplements.ts), read when a
    // combination page or a guide renders — at build, and again whenever it is
    // revalidated inside a function.
    '/\\[locale\\]/\\[category\\]': ['./content/supplements/**/*'],
    '/\\[locale\\]/\\[category\\]/\\[destination\\]': ['./content/supplements/**/*'],
    '/\\[locale\\]/guides/*': ['./content/supplements/**/*'],
    '/sitemap/*': ['./content/blog/**/*'],
  },
  // The offline worker must never be served stale from an HTTP cache, or a
  // fixed release would not reach browsers that installed the old one. It is a
  // static file now (public/sw.js): max-age=0 plus must-revalidate makes every
  // check a cheap ETag round trip to the CDN (usually a 304) rather than a
  // fresh download, and never a function run. At the site root it needs no
  // Service-Worker-Allowed header.
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }],
      },
    ];
  },
  // /sitemap.xml is where crawlers look first, but the sitemap is split into
  // sections (/sitemap/{id}.xml) and Next builds no index for them, so the
  // address answered 500. It now serves the index from app/sitemap-index.xml.
  async rewrites() {
    return {
      beforeFiles: [{ source: '/sitemap.xml', destination: '/sitemap-index.xml' }],
      afterFiles: [],
      fallback: [],
    };
  },

  // /sitemap_index.xml is the underscored spelling every SEO tool and a good
  // many crawlers try first, because that is what the common WordPress plugins
  // emit. We answer at /sitemap.xml, so point the other spelling at it rather
  // than letting it fall through to the locale route.
  async redirects() {
    return [
      { source: '/sitemap_index.xml', destination: '/sitemap.xml', permanent: true },
      // /sitemap-index and /month are redirected in proxy.ts: dot-less paths
      // never reach these rules on Netlify.
    ];
  },
};

export default withNextIntl(nextConfig);
