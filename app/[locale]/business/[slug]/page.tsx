import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import {
  Award,
  BadgeCheck,
  Building2,
  Globe,
  MapPin,
  ShieldCheck,
  Star,
  Timer,
  Users,
  Wallet,
  MessageSquare,
  Camera,
  CircleDashed,
  UserCheck,
  Phone,
} from 'lucide-react';

import type { Locale } from '@/i18n/routing';
import { prerenderLocales } from '@/lib/prerender';
import { Link, getPathname } from '@/i18n/navigation';
import { localeAlternatesFromSlugs, absoluteUrl, businessSeo } from '@/lib/seo';
import { countryName } from '@/lib/country-names';
import {
  getBusinessBySlug,
  getRedirectedBusinessSlug,
  getAllBusinessSlugs,
  getSimilarBusinesses,
} from '@/lib/queries/businesses';
import { getPackagesForBusiness } from '@/lib/queries/packages';
import { getOperatorFacts } from '@/lib/queries/operator-facts';
import { getGuideProfileFor } from '@/lib/tour-guides/queries';
import { GuideFacts } from '@/components/tour-guides/guide-facts';
import { getCategories, getDestinations } from '@/lib/queries/taxonomy';
import { formatPrice } from '@/lib/format';
import { whatsappHref, whatsappNumberFor } from '@/lib/contact/whatsapp';
import { MediaFallback } from '@/components/media/media-fallback';
import { CardImage } from '@/components/cards/card-image';
import { PackageCard } from '@/components/cards/package-card';
import { BusinessCard } from '@/components/cards/business-card';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { TrackView, TrackedLink } from '@/components/analytics/tracked';
import { Section } from '@/components/layout/section';
import { PublicGallery } from '@/components/media/public-gallery';
import { ReviewList, type PublicReview } from '@/components/reviews/review-list';
import { ReviewForm } from '@/components/reviews/review-form';
import { FavoriteButton } from '@/components/quote/favorite-button';
import { createPublicClient } from '@/lib/supabase/public';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { PageView } from '@/components/analytics/page-view';
import { LiveDeal } from '@/components/business/live-deal';
import { BusinessActionBar } from '@/components/business/action-bar';
import { PinMap } from '@/components/map/pin-map';
import { PayOperator } from '@/components/business/pay-operator';
import { RegisterChecks } from '@/components/business/register-checks';
import { PhotoCarousel } from '@/components/engagement/photo-carousel';
import { Comments, type PublishedComment } from '@/components/engagement/comments';
import { PhotoUpload } from '@/components/engagement/photo-upload';
import { LikeButton } from '@/components/engagement/like-button';
import { UnclaimedNotice } from '@/components/business/unclaimed-notice';
import { meetsCuration } from '@/lib/curation';
import { WhatsAppGlyph } from '@/components/ui/whatsapp-glyph';
import { EndBand } from '@/components/home/sections';
import { ShareButton } from '@/components/business/share-button';

type Params = { locale: Locale; slug: string };

export async function generateStaticParams() {
  // Business slugs are locale-independent, so one lookup covers every locale.
  // Only the prerendered locales are built here; the rest render on first
  // request and are cached from then on. See lib/prerender.ts.
  const slugs = await getAllBusinessSlugs();
  return prerenderLocales.flatMap((locale) => slugs.map((slug) => ({ locale, slug })));
}

/** schema.org types per category key; anything else is a LocalBusiness. */
const SCHEMA_TYPE_BY_CATEGORY: Record<string, string> = {
  safaris: 'TravelAgency',
  'tour-guides': 'TravelAgency',
  hotels: 'LodgingBusiness',
  restaurants: 'Restaurant',
  'car-rental': 'AutoRental',
};

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  const business = await getBusinessBySlug(slug, locale);
  if (!business) return {};

  // getCategories is cached, so naming the trade here costs nothing the page
  // was not already going to fetch when it renders.
  const categories = await getCategories(locale);
  const category =
    categories.find((c) => c.id === business.primaryCategoryId)?.nameSingular ??
    categories.find((c) => business.categoryIds.includes(c.id))?.nameSingular ??
    null;

  const { title, description } = businessSeo({
    name: business.name,
    category,
    city: business.city,
    country: countryName(business.countryCode, locale),
    ratingAvg: business.ratingAvg,
    ratingCount: business.ratingCount,
    foundedYear: business.foundedYear,
    isVerified: business.isVerified,
    seoTitle: business.seoTitle,
    seoDescription: business.seoDescription,
  });

  return {
    title,
    description,
    alternates: localeAlternatesFromSlugs('/business/[slug]', business.allSlugs, locale),
    // A listing carrying only imported map data is served, linked and
    // searchable, but not offered to a search engine as a destination of its
    // own. follow stays on: the page's links to its destination, its category
    // and the directory are worth crawling even when the page is not worth
    // indexing.
    ...(business.isIndexable ? {} : { robots: { index: false, follow: true } }),
    openGraph: {
      type: 'profile',
      title: business.name,
      description,
    },
  };
}

export default async function BusinessPage({ params }: { params: Promise<Params> }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);

  const business = await getBusinessBySlug(slug, locale);
  if (!business) {
    // A listing merged into another keeps its old address working.
    const to = await getRedirectedBusinessSlug(slug);
    if (to) {
      permanentRedirect(getPathname({ href: { pathname: '/business/[slug]', params: { slug: to } }, locale }));
    }
    notFound();
  }

  // Gallery and reviews read through the public client so this page stays
  // statically generated. Both are public data — RLS returns exactly what an
  // anonymous visitor may see, which is what a page rendered once and served to
  // everyone needs.
  const publicDb = createPublicClient();

  const [
    packages,
    categories,
    destinations,
    similar,
    gallery,
    reviews,
    t,
    tCommon,
    tNav,
    tMap,
    tEng,
    tCard,
    paymentMethods,
    commentRows,
    travelerPhotos,
    facts,
    guideProfile,
  ] = await Promise.all([
      getPackagesForBusiness(business.id, locale),
      getCategories(locale),
      getDestinations(locale),
      // Cached and shared across listings — see getSimilarBusinesses. Calling
      // searchBusinesses directly here is what saturated the connection pool
      // once this page became static.
      getSimilarBusinesses(locale, business.categoryIds[0]),
      publicDb
        .from('media')
        .select('id, public_url, caption, alt_text')
        .eq('business_id', business.id)
        .eq('kind', 'gallery')
        .order('sort_order'),
      publicDb
        .from('reviews')
        .select(
          'id, rating, title, body, created_at, is_verified_enquiry, is_verified_booking, owner_reply, owner_replied_at, profiles!reviews_author_id_fkey (full_name)',
        )
        .eq('business_id', business.id)
        .eq('status', 'published')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(50),
      getTranslations('business'),
      getTranslations('common'),
      getTranslations('nav'),
      getTranslations('map'),
      getTranslations('engagement'),
      getTranslations('card'),
      // Only active methods, and only through the public client, so the RLS
      // policy in 053 is what decides visibility rather than this query.
      publicDb
        .from('business_payment_methods')
        .select('id, provider, label')
        .eq('business_id', business.id)
        .eq('is_active', true)
        .order('provider'),
      // Published only. The RLS policy in 055 enforces this too; asking for it
      // here as well means a pending comment never even crosses the wire.
      publicDb
        .from('business_comments')
        .select('id, author_name, body, is_recommendation, created_at')
        .eq('business_id', business.id)
        .eq('status', 'published')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(50),
      publicDb
        .from('traveler_photos')
        .select('id, public_url, caption, uploaded_by, profiles (full_name)')
        .eq('business_id', business.id)
        .eq('status', 'published')
        .order('created_at', { ascending: false })
        .limit(24),
      // Register checks, trip intents and activities (migration 074). Read
      // here rather than inside the component so the page stays static: the
      // component takes rows and renders them.
      getOperatorFacts(business.id),
      // A local tour guide's profile (migration 098), when this listing is one.
      // In the same batch rather than awaited after it: a separate await was one
      // more Ohio-to-Ireland round trip on every listing render, and listing
      // renders are most of the function time Netlify bills.
      getGuideProfileFor(business.id),
    ]);

  // The operator states the currency, so the listing prints what they actually
  // charge in rather than a converted guess that is wrong the day after render.
  // Every photograph, in the order a reader should meet them: the cover first
  // because it is the one chosen to represent the place, then the operator's
  // gallery, then travellers' own. Deduplicated by URL — the cover is usually
  // also a gallery row, and a carousel that shows the same picture twice looks
  // broken rather than thorough.
  const carouselPhotos = [
    ...(business.coverImageUrl
      ? [{ url: business.coverImageUrl, alt: business.name, credit: null }]
      : []),
    ...(gallery.data ?? []).map((g) => ({
      url: g.public_url as string,
      alt: (g.alt_text as string | null) ?? business.name,
      credit: null,
    })),
    ...(travelerPhotos.data ?? []).map((p) => ({
      url: p.public_url,
      alt: p.caption ?? business.name,
      credit:
        (p.profiles as unknown as { full_name: string | null } | null)?.full_name ?? 'a traveller',
    })),
  ].filter(
    (photo, i, all) => photo.url && all.findIndex((x) => x.url === photo.url) === i,
  );

  const likeCount = business.likeCount;

  const money = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: business.dayRateCurrency ?? 'USD',
    maximumFractionDigits: 0,
  });

  // Nothing here reads the session, and that is deliberate.
  //
  // This page used to resolve the signed-in user and their saved state on the
  // server, with a comment claiming the cookie read was "confined to this one
  // boolean rather than being allowed to make the whole page dynamic". It is
  // not confinable. cookies() is a Request-time API: touching it anywhere in a
  // route's tree opts the whole route into dynamic rendering, and Cache
  // Components — the feature that would let a static shell keep a dynamic hole
  // — is not enabled here.
  //
  // Measured on the live site before this changed: no X-Nextjs-Prerender,
  // Cache-Control: no-store, and 7.5 seconds per view, on every listing, for
  // every visitor and every crawl. The build paid for it twice, running each
  // page's queries and then discarding the output as dynamic.
  //
  // The four client components below ask the browser instead, which is the
  // pattern the header has always used. See components/auth/use-session-user.

  const businessCategories = categories.filter((c) => business.categoryIds.includes(c.id));
  // The one category that labels the page: the media fallback's icon and label
  // (§5.1.2) and the category pill beside the H1 (§7.3). Resolved here rather
  // than in the query because this list is already loaded for the chips below.
  const primaryCategory =
    categories.find((c) => c.id === business.primaryCategoryId) ?? businessCategories[0] ?? null;
  const businessDestinations = destinations.filter((d) =>
    business.destinationIds.includes(d.id),
  );
  // §7.3.6 / §9.2: "Similar operators: same category and region, Tanzania,
  // §9.2 photo rule, max 3". The gate is the `similar` surface's lower bar —
  // claimed or licence-checked, three photos, a traveller category — because
  // recommending an operator is a stronger act than listing one.
  //
  // If fewer than one survives the section hides itself below, which on this
  // data is the usual outcome and is the point: a "similar operators" row of
  // unclaimed stubs with no photographs is three more dead ends, not a
  // recommendation.
  const similarBusinesses = similar.items
    .filter((b) => b.id !== business.id && meetsCuration(b, 'similar'))
    .slice(0, 3);

  let country: string | null = null;
  if (business.countryCode) {
    try {
      country =
        new Intl.DisplayNames([locale], { type: 'region' }).of(business.countryCode.toUpperCase()) ??
        null;
    } catch {
      country = business.countryCode;
    }
  }
  // "Arusha, Tanzania, Tanzania" (mobile audit, 2026-11-14): a good many
  // imported rows carry the country inside `city`, and appending the country
  // again printed it twice under the name of the business. The city keeps
  // whatever else it says; only a trailing repeat of the country is dropped.
  const cityParts = (business.city ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  while (
    country &&
    cityParts.length > 1 &&
    cityParts[cityParts.length - 1].toLowerCase() === country.toLowerCase()
  ) {
    cityParts.pop();
  }
  const place = [cityParts.join(', ') || null, country].filter(Boolean).join(', ');

  // The listing's WhatsApp number, else its mobile. Through the tracked route,
  // which counts the chat as a contact and writes the opening message.
  const wa =
    !business.isDemo &&
    whatsappNumberFor({ whatsapp: business.whatsapp, phone: business.phone, countryCode: business.countryCode })
      ? whatsappHref(business.id, 'profile', locale)
      : null;

  const verifiedChecks = [
    business.licenceCheckedAt ? tCommon('checkLicence') : null,
    business.registrationCheckedAt ? tCommon('checkRegistration') : null,
    business.identityCheckedAt ? tCommon('checkIdentity') : null,
  ].filter((c): c is string => Boolean(c));

  const jsonLd = {
    '@context': 'https://schema.org',
    // The schema.org type for the trade (SEO brief T9): a safari company is a
    // TravelAgency to a search engine, a lodge a LodgingBusiness.
    '@type': SCHEMA_TYPE_BY_CATEGORY[primaryCategory?.key ?? ''] ?? 'LocalBusiness',
    name: business.name,
    description: business.shortDescription ?? undefined,
    // This page's own URL in this language, not always the English one.
    url: absoluteUrl(getPathname({ href: { pathname: '/business/[slug]', params: { slug } }, locale })),
    // The operator's own site is the one other profile this listing can
    // vouch for; social profiles are not stored.
    ...(business.website && /^https?:\/\//.test(business.website) ? { sameAs: [business.website] } : {}),
    ...(business.logoUrl ? { logo: business.logoUrl } : {}),
    ...(business.phone ? { telephone: business.phone } : {}),
    // addressCountry was the literal 'TZ'. True of every listing when it was
    // written; false for 408 of 412 the moment the Kenyan and Ugandan registers
    // were seeded. The same mistake as the destination pages' containedInPlace,
    // in a different file, and just as invisible — a wrong country is a valid
    // string, so nothing fails.
    ...(business.city || business.countryCode
      ? {
          address: {
            '@type': 'PostalAddress',
            ...(business.city ? { addressLocality: business.city } : {}),
            ...(business.countryCode ? { addressCountry: business.countryCode } : {}),
          },
        }
      : {}),
    ...(business.latitude && business.longitude && !business.locationNeedsReview
      ? { geo: { '@type': 'GeoCoordinates', latitude: business.latitude, longitude: business.longitude } }
      : {}),
    // Only emit a rating when one actually exists — an aggregateRating with zero
    // reviews is a structured-data error and can cost the whole rich result.
    ...(business.ratingCount > 0
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: business.ratingAvg,
            reviewCount: business.ratingCount,
          },
        }
      : {}),
  };

  return (
    <>
      <PageView locale={locale} businessId={business.id} />
      <TrackView event="business_viewed" props={{ slug: business.slug }} />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* The header as Tripadvisor and GetYourGuide lay it out: on white, the
          name large and bold, the rating and the place under it, Share and
          Save to the right, then the photographs as a mosaic. It replaces a
          full-width photograph with the name in white over it: on the half of
          listings with no photograph, that was a drawing with a title on it,
          and on the rest the photograph decided whether the name could be read. */}
      <section className="bg-background">
        <div className="container-page pt-6 sm:pt-8">
          <Breadcrumbs
            locale={locale}
            items={[
              { label: 'Explore Tanzania', href: '/' },
              { label: tNav('directory'), href: '/directory' },
              { label: business.name },
            ]}
          />

          <div className="mt-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {/* Exactly one of three states, always shown: a reader deciding
                    whether to trust a phone number needs to know who put it here. */}
                {business.isVerified ? (
                  /* `claimed`, not `licence`. The licence colour is reserved
                     for the mark below, which is the only one of the two that
                     has a licence behind it — this badge says the operator is
                     real and reachable, and 23 of the 31 listings wearing it
                     have no licence number on file at all. */
                  <Badge
                    variant="claimed"
                    // SEO brief T14: the chip says what was checked, not just that something was.
                    title={[
                      tCommon('verifiedHelp'),
                      verifiedChecks.length ? tCommon('verifiedChecks', { checks: verifiedChecks.join(', ') }) : null,
                      business.verifiedAt ? tCommon('verifiedOn', { date: business.verifiedAt.slice(0, 10) }) : null,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <BadgeCheck className="size-3" aria-hidden />
                    {tCommon('verified')}
                  </Badge>
                ) : business.isUnclaimed ? (
                  <Badge variant="outline" title={tCommon('unclaimedHelp')}>
                    <CircleDashed className="size-3" aria-hidden />
                    {tCommon('unclaimed')}
                  </Badge>
                ) : (
                  <Badge variant="outline" title={tCommon('claimedHelp')}>
                    <UserCheck className="size-3" aria-hidden />
                    {tCommon('claimed')}
                  </Badge>
                )}
                {/* The §6.4 licence tier, and the only badge on this page that
                    asserts one. It needs a date and a named source, which
                    migration 079 makes a database constraint rather than a
                    convention — so this cannot appear on a listing nobody
                    checked. It starts on zero listings, deliberately: no date
                    was backfilled onto the 17 numbers on file, because we hold
                    no record of anyone checking them. */}
                {business.licenceCheckedAt && business.licenseNumber && (
                  <Badge variant="licence" title={tCommon('licenceCheckedHelp')}>
                    <ShieldCheck className="size-3" aria-hidden />
                    {tCommon('licenceChecked')}
                  </Badge>
                )}
                {businessCategories.slice(0, 2).map((c) => (
                  <Badge key={c.id} variant="secondary">
                    {c.name}
                  </Badge>
                ))}
                {business.isDemo && <Badge variant="demo">{tCommon('demoData')}</Badge>}
              </div>

              <h1 className="mt-4 font-display text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl">
                {business.name}
              </h1>

              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                {business.ratingCount > 0 && (
                  <a href="#reviews" className="group flex items-center gap-1.5">
                    <span className="flex" aria-hidden>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Star
                          key={n}
                          className={
                            n <= Math.round(business.ratingAvg)
                              ? 'size-4 fill-warning text-warning'
                              : 'size-4 fill-muted text-muted'
                          }
                        />
                      ))}
                    </span>
                    <span className="font-bold tabular-nums">{business.ratingAvg.toFixed(1)}</span>
                    <span className="text-muted-foreground underline-offset-4 group-hover:underline">
                      {tEng('reviewsCount', { count: business.ratingCount })}
                    </span>
                  </a>
                )}
                {place && (
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <MapPin className="size-4" aria-hidden />
                    {place}
                  </span>
                )}
                {business.avgResponseMinutes !== null && (
                  <span className="flex items-center gap-1.5 text-success">
                    <Timer className="size-4" aria-hidden />
                    {tCard('respondsIn', {
                      hours: Math.max(1, Math.round(business.avgResponseMinutes / 60)),
                    })}
                  </span>
                )}
              </div>

              {business.tagline && (
                <p className="mt-2 max-w-3xl text-muted-foreground">{business.tagline}</p>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <ShareButton title={business.name} />
              <FavoriteButton businessId={business.id} showLabel />
            </div>
          </div>

          {/* One large photograph and two beside it, as on Tripadvisor; the
              rest are a click away in the photo section. One photograph fills
              the width; none gets the drawn landscape, short, rather than a
              grey box. */}
          <div className="relative mt-5 overflow-hidden rounded-2xl bg-muted">
            {carouselPhotos.length >= 3 ? (
              <div className="grid h-[clamp(12rem,40vw,27rem)] gap-1.5 md:grid-cols-[2fr_1fr] md:grid-rows-2">
                {carouselPhotos.slice(0, 3).map((photo, i) => (
                  <div
                    key={photo.url}
                    className={i === 0 ? 'relative md:row-span-2' : 'relative hidden md:block'}
                  >
                    <CardImage
                      src={photo.url}
                      alt={photo.alt}
                      sizes={i === 0 ? '(min-width: 768px) 66vw, 100vw' : '33vw'}
                      className="object-cover"
                      categoryIcon={primaryCategory?.icon}
                      categoryName={primaryCategory?.name}
                      priority={i === 0}
                      quality={70}
                    />
                  </div>
                ))}
              </div>
            ) : carouselPhotos.length > 0 ? (
              <div className="relative h-[clamp(12rem,40vw,27rem)]">
                <CardImage
                  src={carouselPhotos[0].url}
                  alt={carouselPhotos[0].alt}
                  sizes="100vw"
                  className="object-cover"
                  categoryIcon={primaryCategory?.icon}
                  categoryName={primaryCategory?.name}
                  priority
                  quality={70}
                />
              </div>
            ) : (
              // §5.1.3: with no real photo, a compact 160px fallback banner.
              // Not a full-bleed drawing of a landscape the site has never
              // seen, and 160px rather than 27rem because an empty slot should
              // not be the largest thing on the page.
              <MediaFallback
                icon={primaryCategory?.icon}
                label={primaryCategory?.name}
                className="h-40 w-full"
              />
            )}

            {carouselPhotos.length > 1 && (
              <a
                href="#photos"
                className="absolute bottom-3 right-3 flex items-center gap-2 rounded-full bg-card px-4 py-2 text-sm font-semibold shadow-md transition-colors hover:bg-muted"
              >
                <Camera className="size-4" aria-hidden />
                {t('seeAllPhotos', { count: carouselPhotos.length })}
              </a>
            )}
          </div>
        </div>
      </section>

      {/* The actions, immediately under the hero. They used to sit in a sidebar
          card two thirds down, which on a phone is below three screens of
          description — where a listing loses the person who already decided to
          make contact. */}
      {/* §6.11, phones only. Directions moved into the Location section and
          Website into the contact card; §6.11 names the three controls that
          belong here. */}
      <BusinessActionBar
        locale={locale}
        slug={business.slug}
        name={business.name}
        phone={business.phone}
        whatsappUrl={wa}
      />

      {business.isUnclaimed && (
        <div className="container-page pt-6">
          <UnclaimedNotice slug={business.slug} />
        </div>
      )}

      {/* Where this operator actually is. The page has held the coordinates
          all along — they go into the JSON-LD and the directions link — and
          showed them to nobody. A traveller choosing between two lodges is
          asking a question about a place, and a place is best answered with
          one. Nothing renders without coordinates; a listing placed from its
          town name rather than its address says so on the pin. */}
      {business.latitude !== null && business.longitude !== null && !business.locationNeedsReview && (
        <section className="container-page pt-8">
          <h2 className="font-display text-xl font-semibold sm:text-2xl">{tMap('single')}</h2>
          {business.address && (
            <p className="mt-2 text-sm text-muted-foreground">{business.address}</p>
          )}
          <PinMap
            className="mt-4"
            label={tMap('single')}
            center={{ lat: Number(business.latitude), lng: Number(business.longitude) }}
            pins={[
              {
                id: business.id,
                slug: business.slug,
                name: business.name,
                lat: Number(business.latitude),
                lng: Number(business.longitude),
                isVerified: business.isVerified,
                tagline: business.tagline,
                precision: business.locationPrecision,
                city: business.city,
                href: getPathname({
                  href: { pathname: '/business/[slug]', params: { slug: business.slug } },
                  locale,
                }),
              },
            ]}
          />
        </section>
      )}

      {/* Paying the operator, placed after the map and before the detail: a
          reader who has got this far has decided who, and the next question is
          how. Renders nothing until an operator connects a gateway. */}
      {(paymentMethods.data ?? []).length > 0 && (
        <section className="container-page pt-8">
          <PayOperator
            businessName={business.name}
            methods={paymentMethods.data ?? []}
            locale={locale}
          />
        </section>
      )}

      {/* Above the fold-ish and above the detail, because an offer is the
          reason to read the rest. Renders nothing when there is no live one,
          which is nearly always — a "no current offers" box on 1,329 pages
          would be 1,329 pages of nothing. */}
      <LiveDeal businessId={business.id} locale={locale} />

      <div className="container-page py-section">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-[1.6fr_1fr]">
          <div className="space-y-12">
            {guideProfile && <GuideFacts guide={guideProfile} />}
            {business.description && !business.isCompiled && (
              <section>
                <h2 className="text-2xl font-semibold">{t('about')}</h2>
                <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
                  {business.description}
                </p>
              </section>
            )}

            {business.services.length > 0 && (
              <section>
                <h2 className="text-2xl font-semibold">{t('services')}</h2>
                <ul className="mt-5 divide-y rounded-2xl border">
                  {business.services.map((s) => (
                    <li key={s.id} className="flex items-start justify-between gap-4 p-4">
                      <div>
                        <p className="font-medium">{s.name}</p>
                        {s.description && (
                          <p className="mt-1 text-sm text-muted-foreground">{s.description}</p>
                        )}
                      </div>
                      {s.priceFrom !== null && (
                        <p className="shrink-0 text-sm font-medium">
                          {tCommon('from')} {formatPrice(s.priceFrom, s.currency, locale)}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {businessDestinations.length > 0 && (
              <section>
                <h2 className="text-xl font-semibold sm:text-2xl">{t('destinationsServed')}</h2>
                {/* Compact (2026-10): one swipeable line on a phone. */}
                <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:mt-5 sm:flex-wrap sm:gap-2.5 sm:overflow-visible sm:px-0">
                  {businessDestinations.map((d) => (
                    <Link
                      key={d.id}
                      href={{ pathname: '/destinations/[slug]', params: { slug: d.slug } }}
                      className="shrink-0 whitespace-nowrap rounded-full border px-4 py-2 text-sm transition-colors hover:border-primary hover:bg-primary/5 hover:text-primary"
                    >
                      {d.name}
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {/* Every photograph the listing has, rotating: cover, operator
                gallery and approved traveller photographs in one run, the cover
                first. The grid below stays, because a carousel is for looking
                and a grid is for finding. Traveller photographs are credited;
                the operator's are not, because they are the operator's own.

                In this column, beside the contact card, rather than full width
                after it: most listings say only a line or two here, which left
                about 340px blank next to the card, and a full-width 16:9
                photograph stood about 700px tall. */}
            {carouselPhotos.length > 0 && (
              <section id="photos">
                <h2 className="text-xl font-semibold sm:text-2xl">{t('photos')}</h2>
                {/* Compact (2026-10): on a phone the grid alone - the
                    carousel would open on the same photograph as the top of
                    the page, one screen up. */}
                <PhotoCarousel
                  photos={carouselPhotos}
                  className={cn(
                    'mt-5 aspect-[16/9] w-full',
                    (gallery.data?.length ?? 0) > 0 && 'max-sm:hidden',
                  )}
                  priority
                />
                {(gallery.data?.length ?? 0) > 0 && (
                  <div className="mt-3 sm:mt-6">
                    <PublicGallery images={gallery.data ?? []} />
                  </div>
                )}
              </section>
            )}

            {/* The importer's sentence, printed as what it is. It used to open
                2,207 listings as an "About" article — the same sentence with
                the name and the address swapped — which is the shape Google's
                scaled-content policy names, and is what an AdSense reviewer
                clicking into this directory saw on nearly every page. Kept
                rather than deleted because it carries the map source's
                attribution. */}
            {business.isCompiled && business.description && (
              <p className="text-caption border-t pt-6 text-muted-foreground">
                {business.description}
              </p>
            )}
          </div>

          {/* Contact rail — the conversion path. Sticky so the quote CTA stays
              reachable however far the visitor scrolls. */}
          <aside className="lg:sticky lg:top-[calc(var(--header-h)+1.5rem)] lg:self-start">
            <div className="rounded-2xl border bg-card p-6 shadow-sm">
              {business.dayRateLow !== null && (
                <div className="mb-5 border-b pb-5">
                  <p className="text-sm text-muted-foreground">{tCommon('from')}</p>
                  <p className="tabular-nums">
                    <span className="text-3xl font-bold">
                      {money.format(business.dayRateLow)}
                    </span>
                    <span className="text-sm text-muted-foreground"> {tCard('perDay')}</span>
                  </p>
                  <p className="mt-1.5 text-xs text-muted-foreground">{t('dayRateHint')}</p>
                </div>
              )}
              <h2 className="text-lg font-semibold">{t('contact')}</h2>

              <div className="mt-5 space-y-3">
                <Button asChild size="lg" className="w-full">
                  <Link
                    href={{ pathname: '/request-quote', query: { business: business.slug } }}
                  >
                    {t('requestQuote')}
                  </Link>
                </Button>

                {/* §7.3: "WhatsApp (whatsapp md) and Call (secondary md) side
                    by side". Side by side rather than stacked because they are
                    the same decision — reach this operator now — and stacking
                    them made the card three full-width buttons deep, which
                    reads as three separate things to consider. */}
                {(wa || business.phone) && (
                  <div className="flex gap-2">
                    {wa && (
                      <Button asChild variant="whatsapp" className="flex-1">
                        {/* External, so a plain anchor rather than locale-aware Link. */}
                        <a href={wa} target="_blank" rel="nofollow noopener noreferrer">
                          <WhatsAppGlyph />
                          {t('whatsapp')}
                        </a>
                      </Button>
                    )}
                    {business.phone && (
                      <Button asChild variant="secondary" className="flex-1">
                        <TrackedLink
                          href={`tel:${business.phone}`}
                          event="phone_clicked"
                          props={{ slug: business.slug }}
                        >
                          <Phone className="size-4" aria-hidden />
                          {t('call')}
                        </TrackedLink>
                      </Button>
                    )}
                  </div>
                )}

                {business.website && (
                  <Button asChild variant="ghost" size="lg" className="w-full">
                    <a href={business.website} target="_blank" rel="noopener noreferrer nofollow">
                      <Globe className="size-4" aria-hidden />
                      {t('website')}
                    </a>
                  </Button>
                )}
              </div>

              <dl className="mt-6 space-y-3 border-t pt-6 text-sm">
                {business.foundedYear && (
                  <div className="flex items-center justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <Building2 className="size-3.5" aria-hidden />
                      {t('founded')}
                    </dt>
                    <dd className="font-medium">{business.foundedYear}</dd>
                  </div>
                )}
                {business.teamSize && (
                  <div className="flex items-center justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <Users className="size-3.5" aria-hidden />
                      {t('teamSize')}
                    </dt>
                    <dd className="font-medium">{t('people', { count: business.teamSize })}</dd>
                  </div>
                )}
                {business.dayRateLow !== null && business.dayRateHigh !== null && (
                  <div className="flex items-start justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <Wallet className="size-3.5" aria-hidden />
                      {t('dayRate')}
                    </dt>
                    <dd className="text-right font-medium tabular-nums">
                      {t('dayRateValue', {
                        low: money.format(business.dayRateLow),
                        high: money.format(business.dayRateHigh),
                      })}
                    </dd>
                  </div>
                )}
                {business.associations && (
                  <div className="flex items-start justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <Award className="size-3.5" aria-hidden />
                      {t('associations')}
                    </dt>
                    <dd className="text-right font-medium">{business.associations}</dd>
                  </div>
                )}
                {business.licenseNumber && (
                  <div className="flex items-start justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <ShieldCheck className="size-3.5" aria-hidden />
                      {t('license')}
                    </dt>
                    <dd className="text-right font-medium">
                      {business.licenseNumber}
                      {/* The number alone says only that somebody typed it in.
                          Naming the source and the date is what separates it
                          from an operator's own assertion — and where no check
                          has been recorded, this line is simply absent rather
                          than reassuring. */}
                      {business.licenceCheckedAt && business.licenceCheckedSource && (
                        <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                          {t('licenceCheckedOn', {
                            date: new Date(business.licenceCheckedAt).toLocaleDateString(locale, {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                              timeZone: 'UTC',
                            }),
                            source: business.licenceCheckedSource,
                          })}
                        </span>
                      )}
                    </dd>
                  </div>
                )}
                {/* §6.4: "Response time / response rate: show only when there
                    are ≥ 5 enquiries; never show 0%."

                    The row is gone rather than gated, because the denominator
                    does not exist in public data. The enquiry count lives in
                    `lead_businesses`, one row per enquiry sent, and that table
                    is not readable by an anonymous visitor — there is no
                    denormalised count on `businesses` either, only the rate
                    itself. So nothing on this page can distinguish "100%, from
                    one enquiry" from "100%, from forty", and §6.4 exists
                    precisely to stop the first being printed as if it were the
                    second.

                    This also removes the bug the audit found: the old test was
                    `!== null`, so a listing whose rate is 0 published "Response
                    rate 0%" — on 71 of the 73 listings that had the column set.
                    It reads as "this operator ignores people" when it means
                    nobody has enquired yet.

                    To bring it back: denormalise an `enquiry_count` onto
                    `businesses` the way `rating_count` already is, then gate on
                    showsResponse() in lib/badges.ts, which is written and
                    waiting for that number. */}
              </dl>

              {/* Compact (2026-10): the category badges that closed this card
                  are gone - the same badges already head the page. */}
            </div>

            {/* What the industry registers say, including the ones that did not
                carry this operator. Below the details card rather than inside
                it: a register check is not another attribute like a phone
                number, it is the evidence behind the rest of the page. */}
            <RegisterChecks registers={facts.registers} locale={locale} />

            {facts.activities.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-lg font-semibold">{t('activities.title')}</h2>
                <ul className="flex flex-wrap gap-2">
                  {facts.activities.map((a) => (
                    <li key={a}>
                      <Badge variant="secondary">{t(`activities.${a}`)}</Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      </div>

      <Section title={tEng('commentsTitle')} muted>
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_380px]">
          <Comments
            businessId={business.id}
            comments={(commentRows.data ?? []) as PublishedComment[]}
            locale={locale}
          />
          <div className="space-y-6">
            <div>
              <h3 className="font-display text-lg font-semibold">{tEng('photosTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {tEng('photosCount', { count: travelerPhotos.data?.length ?? 0 })}
              </p>
            </div>
            <PhotoUpload businessId={business.id} />
          </div>
        </div>
      </Section>

      {packages.length > 0 && (
        <Section title={t('packages')} muted>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {packages.map((p) => (
              <PackageCard key={p.id} pkg={p} locale={locale} />
            ))}
          </div>
        </Section>
      )}

      {/* Everything a reader can do or has done, in one line, under the
          content and above the reviews. Four counts in four different places
          is four things to find; one row is one glance. */}
      {/* Compact (2026-10): on a phone just the Love button - the three counts
          repeat what the comments, photos and reviews sections already say. */}
      <div className="container-page pt-6 sm:pt-10">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border bg-card p-3 sm:p-5 max-sm:[&>span]:hidden">
          <LikeButton businessId={business.id} initialCount={likeCount} />
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <MessageSquare className="size-4" aria-hidden />
            {tEng('commentsCount', { count: commentRows.data?.length ?? 0 })}
          </span>
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <Star className="size-4" aria-hidden />
            {tEng('reviewsCount', { count: reviews.data?.length ?? 0 })}
          </span>
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <Camera className="size-4" aria-hidden />
            {tEng('photosCount', { count: travelerPhotos.data?.length ?? 0 })}
          </span>
        </div>
      </div>

      <Section id="reviews" title={t('reviews')} muted>
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_380px]">
          <ReviewList
            reviews={(reviews.data ?? []) as unknown as PublicReview[]}
            locale={locale}
          />
          <ReviewForm businessId={business.id} />
        </div>
      </Section>

      {similarBusinesses.length > 0 && (
        <Section title={t('similar')}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {similarBusinesses.map((b) => (
              <BusinessCard key={b.id} business={b} />
            ))}
          </div>
        </Section>
      )}

      <EndBand />

      {/* The sticky action bar sits over the foot of every phone screen, so the
          page needs the height back or the end band's button is under it. */}
      <div aria-hidden className="h-20 lg:hidden" />
    </>
  );
}
