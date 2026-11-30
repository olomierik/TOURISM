import { createElement, type ComponentProps } from 'react';
import { createNavigation } from 'next-intl/navigation';
import { routing } from './routing';

/**
 * Locale-aware navigation primitives. Always import Link/redirect/useRouter from
 * here rather than from `next/link` or `next/navigation` — these resolve the
 * localized pathnames defined in routing.ts, so <Link href="/destinations">
 * renders /reiseziele for a German visitor automatically.
 */
const navigation = createNavigation(routing);

export const { redirect, usePathname, useRouter, getPathname } = navigation;

/**
 * next-intl's Link with prefetching off unless a caller asks for it.
 *
 * Next prefetches every link that scrolls into view, and each prefetch is a
 * request for that page's RSC payload carrying an `_rsc` token. The token
 * changes with the page it was requested from, and Netlify caches on it
 * (Netlify-Vary: query=_rsc), so almost every prefetch misses the CDN and runs
 * the server function — even for pages that are fully static. The sidebar,
 * header and footer put fifteen-odd links on every page, so one page view cost
 * fifteen-odd function invocations before the visitor clicked anything.
 *
 * Measured on 30 November 2026, the hour after the site came back from being
 * paused for running out of credits: /de, /de/tierwelt, /de/reiseziele,
 * /de/blog and the other sidebar targets each ran the function on 85-100% of
 * their requests, nearly all of them `?_rsc=` prefetches, and browsers
 * accounted for 580 of the hour's 669 function invocations.
 *
 * A click still navigates client-side; it fetches the payload then instead of
 * in advance. Pass `prefetch` explicitly where a link is near-certain to be
 * followed and the cost is worth it.
 */
export function Link(props: ComponentProps<typeof navigation.Link>) {
  return createElement(navigation.Link, { prefetch: false, ...props });
}
