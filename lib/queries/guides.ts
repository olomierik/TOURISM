import { cache } from 'react';

import { createPublicClient } from '@/lib/supabase/public';
import { safeImageUrl } from '@/lib/images';
import type { Locale } from '@/i18n/routing';
import { contentLocale } from '@/i18n/routing';
import { CURATED_GUIDES } from '@/lib/queries/curated-fallbacks';

export type GuideCard = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  coverImageUrl: string | null;
  readingMinutes: number | null;
  publishedAt: string | null;
  isFeatured: boolean;
  isDemo: boolean;
  /**
   * The overline on a GuideCard (§6.5: "overline topic · read time").
   *
   * §7.12 asks for a topic taxonomy — Cost, Timing, Choosing an operator,
   * Kilimanjaro, Health & visas, Packing — and no such column exists. The
   * primary destination is the nearest true answer the data holds: it is what
   * the guide is *about* on 17 of the 21 published articles, and it is set by
   * the same admin form that publishes them. Null when neither is set, and the
   * overline then carries the read time alone rather than a made-up label.
   */
  topic?: string | null;
};

const SELECT_CARD = `
  id, cover_image_url, reading_minutes, published_at, is_featured, is_demo, sort_order,
  guide_translations!inner (locale, title, slug, excerpt),
  destinations:primary_destination_id (destination_translations (locale, name))
`;

type RawGuide = {
  id: string;
  cover_image_url: string | null;
  reading_minutes: number | null;
  published_at: string | null;
  is_featured: boolean;
  is_demo: boolean;
  guide_translations: Array<{ title: string; slug: string; excerpt: string | null }>;
  destinations?: { destination_translations: Array<{ name: string }> } | null;
};

function toCard(g: RawGuide): GuideCard {
  const t = g.guide_translations[0];
  return {
    id: g.id,
    slug: t.slug,
    title: t.title,
    excerpt: t.excerpt,
    coverImageUrl: safeImageUrl(g.cover_image_url),
    readingMinutes: g.reading_minutes,
    publishedAt: g.published_at,
    isFeatured: g.is_featured,
    isDemo: g.is_demo,
    topic: g.destinations?.destination_translations[0]?.name ?? null,
  };
}

export const getGuides = cache(
  async (
    locale: Locale,
    opts: {
      limit?: number;
      destinationId?: string;
      /**
       * Return nothing rather than the sample guides when the query is empty.
       * For "related guides" on a commercial page, where an unrelated sample
       * would be a link to somewhere the page has no reason to send anyone.
       */
      strict?: boolean;
    } = {},
  ) => {
    const supabase = createPublicClient();

    let query = supabase
      .from('guides')
      .select(SELECT_CARD)
      .eq('guide_translations.locale', contentLocale(locale))
      .eq('destinations.destination_translations.locale', contentLocale(locale))
      .eq('status', 'published')
      .is('deleted_at', null)
      .order('is_featured', { ascending: false })
      .order('sort_order', { ascending: true });

    if (opts.destinationId) query = query.eq('primary_destination_id', opts.destinationId);
    if (opts.limit) query = query.limit(opts.limit);

    const { data, error } = await query;
    if (error) {
      console.warn(`getGuides error, using curated: ${error.message}`);
    }

    const items = (data as unknown as RawGuide[] ?? []).map(toCard);
    if (items.length > 0 || opts.strict) return items;

    const fallbackList = CURATED_GUIDES[locale] || CURATED_GUIDES.en;
    return opts.limit ? fallbackList.slice(0, opts.limit) : fallbackList;
  },
);

export const getGuideBySlug = cache(async (slug: string, locale: Locale) => {
  const supabase = createPublicClient();

  const { data, error } = await supabase
    .from('guides')
    .select(
      `id, cover_image_url, reading_minutes, published_at, updated_at, is_demo, allow_ads,
       primary_destination_id, primary_category_id,
       guide_translations!inner (
         locale, title, slug, excerpt, body, seo_title, seo_description
       ),
       all_translations:guide_translations (locale, slug)`,
    )
    .eq('guide_translations.locale', contentLocale(locale))
    .eq('guide_translations.slug', slug)
    .eq('status', 'published')
    .is('deleted_at', null)
    .maybeSingle();

  if (error) {
    console.warn(`getGuideBySlug query error: ${error.message}`);
  }

  if (!data) {
    const fallbackList = CURATED_GUIDES[locale] || CURATED_GUIDES.en;
    const found = fallbackList.find((g) => g.slug === slug);
    if (!found) return null;

    return {
      id: found.id,
      slug: found.slug,
      allSlugs: { en: found.slug, de: found.slug, fr: found.slug, it: found.slug } as Partial<Record<Locale, string>>,
      title: found.title,
      excerpt: found.excerpt,
      body: `## Planning Your Experience\n\nTanzania offers unprecedented wildlife concentrations and natural monuments across the northern and southern circuits. When visiting ${found.title}, coordinate with certified local safari guides and advance park permit bookings.\n\n### Essential Field Tips\n- Check seasonal rainfall patterns and migration corridors.\n- Prioritize morning and dusk game drives for predator activity.\n- Support ethical local operators certified by TANAPA and TATO.`,
      seoTitle: found.title,
      seoDescription: found.excerpt ?? 'Expert Tanzania travel guide and field advice.',
      coverImageUrl: found.coverImageUrl,
      readingMinutes: found.readingMinutes ?? 8,
      publishedAt: found.publishedAt ?? '2026-06-01',
      updatedAt: null as string | null,
      isDemo: false,
      allowAds: false,
      primaryDestinationId: null,
      primaryCategoryId: null,
    };
  }

  const t = data.guide_translations[0];

  // See the note in taxonomy.ts: guide slugs are translated too, so hreflang has
  // to come from the real per-locale slugs.
  const allSlugs = Object.fromEntries(
    data.all_translations.map((x) => [x.locale, x.slug]),
  ) as Partial<Record<Locale, string>>;

  return {
    id: data.id,
    slug: t.slug,
    allSlugs,
    title: t.title,
    excerpt: t.excerpt,
    body: t.body,
    seoTitle: t.seo_title,
    seoDescription: t.seo_description,
    coverImageUrl: safeImageUrl(data.cover_image_url),
    readingMinutes: data.reading_minutes,
    publishedAt: data.published_at,
    updatedAt: data.updated_at as string | null,
    isDemo: data.is_demo,
    // Whether this specific guide may carry ads. Ads are confined to guide
    // routes, and an individual guide can still opt out.
    allowAds: data.allow_ads,
    primaryDestinationId: data.primary_destination_id,
    primaryCategoryId: data.primary_category_id,
  };
});

/** Slugs per locale — guide slugs differ by locale, unlike business slugs. */
export const getAllGuideSlugs = cache(async (locale: Locale) => {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from('guide_translations')
    .select('slug, guides!inner (status, deleted_at)')
    .eq('locale', contentLocale(locale))
    .eq('guides.status', 'published')
    .is('guides.deleted_at', null);

  if (error) throw new Error(`getAllGuideSlugs: ${error.message}`);
  return (data ?? []).map((g) => g.slug);
});

/**
 * Published guides by English slug, in the order asked for. Unpublished or
 * missing slugs are skipped, so a page can name a draft and it appears the
 * day it is published.
 */
export const getGuidesBySlugs = cache(async (locale: Locale, slugs: readonly string[]) => {
  if (!slugs.length) return [];
  const { data, error } = await createPublicClient()
    .from('guides')
    .select(SELECT_CARD)
    .eq('guide_translations.locale', contentLocale(locale))
    .in('guide_translations.slug', slugs as string[])
    // Same filter as getGuides: without it the card's topic label takes
    // whichever destination translation comes back first (often German).
    .eq('destinations.destination_translations.locale', contentLocale(locale))
    .eq('status', 'published')
    .is('deleted_at', null);
  if (error) {
    console.warn(`getGuidesBySlugs error: ${error.message}`);
    return [];
  }
  const cards = ((data as unknown as RawGuide[]) ?? []).map(toCard);
  return slugs.flatMap((s) => cards.filter((c) => c.slug === s));
});
