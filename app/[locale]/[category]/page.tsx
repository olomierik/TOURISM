import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { MapPin } from 'lucide-react';

import { locales, type Locale } from '@/i18n/routing';
import { Link } from '@/i18n/navigation';
import { localeAlternatesForSegment, absoluteUrl } from '@/lib/seo';
import {
  getCategories,
  getCategoryBySlug,
  getCategorySlugs,
  getCategoryDestinationCounts,
  getDestinations,
} from '@/lib/queries/taxonomy';
import { searchBusinesses } from '@/lib/queries/businesses';
import { BusinessCard } from '@/components/cards/business-card';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { EndBand } from '@/components/home/sections';
import { getSupplement } from '@/lib/content/supplements';
import { DEMOTES_OPERATORS } from '@/lib/directory/demote-operators';
import { PostBody } from '@/components/blog/post-parts';

type Params = { locale: Locale; category: string };

/**
 * Category landing page: /safaris, /hotels, /de/mietwagen.
 *
 * Sits above the category x destination combinations and targets the broader
 * query ("safari operators in Tanzania") while the combinations target the
 * specific one ("safari operators in the Serengeti"). Linking down to every
 * populated destination is what makes those deeper pages discoverable, since
 * nothing else on the site links to all 24 of them.
 */
export async function generateStaticParams() {
  const params: Array<{ locale: string; category: string }> = [];
  for (const locale of locales) {
    const categories = await getCategories(locale);
    for (const c of categories) params.push({ locale, category: c.slug });
  }
  return params;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { locale, category: slug } = await params;
  const category = await getCategoryBySlug(slug, locale);
  if (!category) return {};

  const [{ total }, t] = await Promise.all([
    searchBusinesses(locale, {
      categoryId: category.id,
      perPage: 1,
    }),
    getTranslations({ locale, namespace: 'directory' }),
  ]);

  // The title was the bare category name — "Safaris & Tour Operators",
  // "Restaurants & Food Experiences" — with no place in it, on the pages built
  // to win "tanzania safari tour operator" (154 impressions, position 71.5),
  // "best restaurants in tanzania" (position 2.8, no clicks) and "car rental
  // tanzania" (Search Console, 1-28 Nov 2026). A search result has to say where.
  //
  // The description was the one-line summary alone ("Game drives, fly-in camps
  // and multi-day circuits."). It keeps that line and adds what a searcher
  // cannot tell from it: how many listings, and in which four countries.
  const title = t('categoryTitle', { name: category.name });
  return {
    title,
    description: t('categoryMeta', {
      summary: category.summary ? `${category.summary.trim().replace(/[.!?]?$/, '.')} ` : '',
      count: total,
    }),
    alternates: localeAlternatesForSegment(
      await getCategorySlugs(category.id),
      locale,
    ),
    openGraph: { type: 'website', title },
  };
}

export default async function CategoryPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { locale, category: slug } = await params;
  setRequestLocale(locale);

  const category = await getCategoryBySlug(slug, locale);
  // A slug that is not a category falls through to the combination route, which
  // 404s on its own if that is not valid either.
  if (!category) notFound();

  const [{ items, total }, destinations, counts, tNav, tCommon, tDir] = await Promise.all([
    searchBusinesses(locale, {
      categoryId: category.id,
      perPage: 12,
      demoteSafariOperators: DEMOTES_OPERATORS.has(category.key),
    }),
    getDestinations(locale),
    getCategoryDestinationCounts(category.id),
    getTranslations('nav'),
    getTranslations('common'),
    getTranslations('directory'),
  ]);

  // Hand-written copy for this category in this locale, when there is any
  // (lib/content/supplements.ts). Keyed by the category's stable key, so the
  // file name does not change with the translated URL.
  const supplement = getSupplement('categories', category.key, locale);

  // Only destinations that actually have a listing in this category, so the
  // internal links never lead to an empty page. One query for all of them
  // (getCategoryDestinationCounts), not a directory search per destination.
  const withListings = destinations
    .map((d) => ({ destination: d, count: counts.get(d.id) ?? 0 }))
    .filter((p) => p.count > 0);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: category.name,
    numberOfItems: total,
    itemListElement: items.slice(0, 10).map((b, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: absoluteUrl(`/business/${b.slug}`),
      name: b.name,
    })),
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <div className="container-page pt-6">
        <Breadcrumbs
          locale={locale}
          items={[
            { label: 'Explore Tanzania', href: '/' },
            { label: tNav('directory'), href: '/directory' },
            { label: category.name },
          ]}
        />
      </div>

      <header className="container-page pb-5 pt-4">
        <h1 className="text-3xl font-semibold sm:text-4xl">{category.name}</h1>
        {category.summary && (
          <p className="mt-2 line-clamp-2 max-w-2xl text-base leading-relaxed text-muted-foreground">
            {category.summary}
          </p>
        )}
        <p className="mt-2 text-sm text-muted-foreground">
          {tCommon('results', { count: total })}
        </p>
        {supplement?.lead && (
          <p className="mt-4 max-w-[48rem] text-lg leading-relaxed">{supplement.lead}</p>
        )}
      </header>

      {withListings.length > 0 && (
        <div className="container-page pb-4">
          <h2 className="sr-only">{tNav('destinations')}</h2>
          <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-2 [scrollbar-width:thin]">
            {withListings.map(({ destination, count }) => (
              <li key={destination.id} className="shrink-0">
                <Link
                  href={{
                    pathname: '/[category]/[destination]',
                    params: { category: category.slug, destination: destination.slug },
                  }}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm transition-colors hover:border-primary hover:bg-primary/5 hover:text-primary"
                >
                  <MapPin className="size-3.5" aria-hidden />
                  {destination.name}
                  <span className="text-muted-foreground">{count}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* The h1 above already names the list; a second visible heading
          repeating it only pushed the first cards further down. */}
      <section className="container-page pb-section pt-2" aria-label={category.name}>
        {items.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((b) => (
              <BusinessCard key={b.id} business={b} />
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground">{tCommon('results', { count: 0 })}</p>
        )}
      </section>

      {supplement?.body && (
        <div className="container-page pb-section">
          <div className="mx-auto max-w-[42rem]">
            <PostBody body={supplement.body} showNotes={false} />
            {supplement.checked && (
              <p className="mt-8 text-caption text-muted-foreground">
                {tDir('supplementChecked', { date: new Date(`${supplement.checked}T00:00:00Z`) })}
              </p>
            )}
          </div>
        </div>
      )}

      <EndBand />
    </>
  );
}
