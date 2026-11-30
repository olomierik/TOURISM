/**
 * Builds the offline worker (app/sw.ts) into public/sw.js, once, after
 * `next build`. Runs as the `postbuild` npm script.
 *
 * Why at build time and not from a route:
 *
 * The worker used to be served by app/serwist/[path]/route.ts, a
 * `force-static` route that Serwist builds with esbuild on first request. On
 * Netlify that route was invoked on every request anyway, and in the function
 * bundle app/sw.ts does not exist, so every request ran esbuild for about a
 * second and then failed: "Could not resolve /var/task/app/sw.ts", HTTP 500.
 * Browsers retry the registration on every page load while it fails, so each
 * visit paid a second of billed function compute for an error, and the offline
 * worker never installed for anyone (30 November 2026: 26 requests in an hour,
 * 23 of them 500s, p50 1049ms).
 *
 * As a file in public/ it is served by the CDN like any other static asset: no
 * function, no esbuild at request time, and no dependency on what the host's
 * file tracing happens to include. It runs after `next build` because the
 * precache list includes the build's CSS, which only exists once the build has
 * written it. The Netlify runtime and the Dockerfile both copy public/ after
 * `npm run build`, so the file ships on both hosts.
 *
 * The options are the ones the route used.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSerwistRoute } from '@serwist/turbopack';

const root = process.cwd();
const publicDir = join(root, 'public');

// public/offline.html is not part of the build output Serwist scans, so it is
// added by hand. Its revision is a hash of its contents: a changed offline
// screen reaches returning browsers, an unchanged one is not re-downloaded.
const offlineRevision = createHash('sha256')
  .update(readFileSync(join(publicDir, 'offline.html')))
  .digest('hex')
  .slice(0, 16);

const { GET } = createSerwistRoute({
  swSrc: 'app/sw.ts',
  additionalPrecacheEntries: [{ url: '/offline.html', revision: offlineRevision }],
  useNativeEsbuild: true,
  // Precache only the offline screen and the stylesheets. Installing should
  // not cost a phone a 3 MB download of every script in the app; scripts are
  // cached as the pages that use them are opened (runtime rules in app/sw.ts).
  manifestTransforms: [
    (entries) => ({
      manifest: entries.filter((e) => e.url === '/offline.html' || /\.css(?:\?|$)/.test(e.url)),
      warnings: [],
    }),
  ],
});

for (const file of ['sw.js', 'sw.js.map']) {
  const response = await GET(new Request(`http://localhost/${file}`), {
    params: Promise.resolve({ path: file }),
  });
  const body = await response.text();
  if (!body) {
    console.error(`[build-sw] ${file} came out empty`);
    process.exit(1);
  }
  writeFileSync(join(publicDir, file), body);
  console.log(`[build-sw] public/${file} (${(body.length / 1024).toFixed(1)} KiB)`);
}
