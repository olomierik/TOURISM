import 'server-only';

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cache } from 'react';

import type { Locale } from '@/i18n/routing';
import { parseFrontMatter } from '@/lib/blog/posts';

/**
 * Hand-written copy for one generated page, kept beside the code.
 *
 * The category × destination pages and the guides are built from the database,
 * which is right for the listings and wrong for the one thing those pages were
 * missing in search: something written. /hotels/mount-kenya drew ~690
 * impressions a month (Search Console, 1-28 Nov 2026) for "mount kenya
 * accommodation" and its variants at position ~76, against lodge sites and
 * travel guides, with nothing on the page but a heading, a count and cards.
 *
 * A supplement is a Markdown file at
 *
 *   content/supplements/{kind}/{key}.{locale}.md
 *
 * with optional front matter:
 *
 *   lead:    one or two sentences shown under the page heading
 *   checked: the date the facts and prices in it were last checked
 *
 * A page with no file renders exactly as before, so this is opt-in per page and
 * per locale: an English supplement never appears on the German page. The
 * files ship with the functions through outputFileTracingIncludes in
 * next.config.ts, because a page revalidated at runtime reads them there.
 */
export type Supplement = {
  lead: string | null;
  checked: string | null;
  body: string;
};

export type SupplementKind = 'categories' | 'combos' | 'guides';

const ROOT = path.join(process.cwd(), 'content', 'supplements');
const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const getSupplement = cache(
  (kind: SupplementKind, key: string, locale: Locale): Supplement | null => {
    // Keys come from URL segments; nothing but slug characters reaches the disk.
    const parts = key.split('/');
    if (!parts.length || !parts.every((p) => SEGMENT.test(p))) return null;

    const file = path.join(ROOT, kind, ...parts.slice(0, -1), `${parts.at(-1)}.${locale}.md`);
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      return null;
    }

    const { data, body } = parseFrontMatter(source, file);
    const text = body.trim();
    if (!text && typeof data.lead !== 'string') return null;
    return {
      lead: typeof data.lead === 'string' ? data.lead : null,
      checked: typeof data.checked === 'string' ? data.checked : null,
      body: text,
    };
  },
);
