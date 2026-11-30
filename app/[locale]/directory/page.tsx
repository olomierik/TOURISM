import { Fragment } from 'react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Map as MapIcon } from 'lucide-react';

import type { LocaleParams } from '@/i18n/routing';
import { Link, getPathname } from '@/i18n/navigation';
import { localeAlternates } from '@/lib/seo';
import { getCategories, getDestinations, getTripTagCounts } from '@/lib/queries/taxonomy';
import { searchBusinesses } from '@/lib/queries/businesses';
import { getCountriesWithBusinessCounts, getFacetCounts } from '@/lib/queries/countries';
import { getRegionsByCountry } from '@/lib/queries/regions';
import { detectCountryIntent } from '@/lib/search/country-intent';
import { countryName } from '@/lib/country-names';
import { BusinessCard } from '@/components/cards/business-card';
import { AdSlot } from '@/components/ads/ad-slot';
import { PinMap, type Pin } from '@/components/map/pin-map';
import { FilterBar } from '@/components/directory/filter-bar';
import { IntentChips, isTripIntent } from '@/components/directory/intent-chips';
import { ActivityChips, isTripActivity } from '@/components/directory/activity-chips';
import { PUBLISHED_REGISTERS, isPublishedRegister } from '@/lib/directory/registers';
import { ShowAllListings } from '@/components/directory/show-all-listings';
import { getDirectoryDefaultTier } from '@/lib/directory/visibility';
import { Pagination, PER_PAGE } from '@/components/directory/pagination';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { EndBand } from '@/components/home/sections';
import { PageHero } from '@/components/layout/page-hero';

/** §6.7 sort options, in the order the spec lists them. */
const SORTS = ['recommended', 'rating', 'reviews', 'price', 'newest'] as const;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * The title has to change with the filter.
 *
 * "Tours & Safaris" and "Businesses" in the navigation both land here, and with
 * one shared heading they read as the same page — the results differ, 830
 * against 1,330, but nothing above the fold says so, so a visitor who clicks
 * both concludes the second link is broken.
 *
 * It is also a duplicate-content signal. /directory and
 * /directory?category=safaris shipped the same <title>, the same description
 * and the same <h1>, which is Google being told two URLs are the same page.
 */
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<LocaleParams>;
  searchParams: SearchParams;
}): Promise<Metadata> {
  const { locale } = await params;
  const sp = await searchParams;
  const t = await getTranslations({ locale, namespace: 'directory' });

  const categorySlug = first(sp.category);
  const destinationSlug = first(sp.destination);

  // Any query string at all makes this a slice of the directory, not a page
  // of its own. Only category, destination and region used to count, so
  // ?all=1 (which the home page now links to), ?intent=, ?activity=,
  // ?register=, ?country=, ?sort=, ?q= and ?page= were each a second indexable
  // copy of /directory with the same title and description.
  const isSlice = Object.values(sp).some((v) => (Array.isArray(v) ? v.length > 0 : Boolean(v)));

  const [categories, destinations] = await Promise.all([
    categorySlug ? getCategories(locale) : Promise.resolve([]),
    destinationSlug ? getDestinations(locale) : Promise.resolve([]),
  ]);

  const category = categories.find((c) => c.slug === categorySlug);
  const destination = destinations.find((d) => d.slug === destinationSlug);

  const title = category
    ? destination
      ? t('titleCategoryIn', { category: category.name, place: destination.name })
      : t('titleCategory', { category: category.name })
    : destination
      ? t('titleIn', { place: destination.name })
      : t('title');

  return {
    title,
    description: t('subtitle'),
    // A filtered view is a slice of the directory, not a page of its own. The
    // canonical points home so the filters do not compete with it in the index.
    // localeAlternates already points the canonical at this locale's
    // /directory with no query string. The override that used to follow it
    // set '/directory' for every language, so a filtered German page declared
    // the English directory as its canonical.
    alternates: localeAlternates('/directory', locale),
    ...(isSlice ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function DirectoryPage({
  params,
  searchParams,
}: {
  params: Promise<LocaleParams>;
  searchParams: SearchParams;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const sp = await searchParams;
  const q = first(sp.q);
  const countryCode = first(sp.country);
  const regionSlug = first(sp.region);
  const categorySlug = first(sp.category);
  const destinationSlug = first(sp.destination);
  const rating = first(sp.rating);
  const verified = first(sp.verified);
  const sort = first(sp.sort);
  const intentParam = first(sp.intent);
  const activityParam = first(sp.activity);
  const registerParam = first(sp.register);
  const activity = isTripActivity(activityParam) ? activityParam : undefined;
  const register = isPublishedRegister(registerParam) ? registerParam : undefined;
  const showAll = first(sp.all) === '1';
  const page = Number(first(sp.page) ?? '1') || 1;
  const anywhere = first(sp.anywhere) === '1';

  // Someone typing a country name is saying where they want to go, not asking
  // for every listing that mentions the word. Without this, "tanzania" returned
  // six Nairobi operators whose business name is "Kenya and Tanzania Safaris" —
  // a correct text match and the wrong answer.
  //
  // Only when no country was chosen in the dropdown, which always wins, and only
  // when the reader has not asked to search everywhere.
  const intent = countryCode || anywhere ? null : detectCountryIntent(q);
  // Every country by default. The Country select in the FilterBar narrows to
  // one, and a country typed into the search box still narrows (with a
  // one-click way out below the count).
  const effectiveCountry = countryCode ?? intent?.code;
  const effectiveQ = intent ? intent.rest || undefined : q;
  const searchCountry =
    effectiveCountry && /^[A-Za-z]{2}$/.test(effectiveCountry)
      ? effectiveCountry.toUpperCase()
      : undefined;

  // Everything that depends only on the URL is asked for at once. The visibility
  // tier and the trip-tag counts used to be awaited on their own, before and
  // after the search, and each wait is a round trip from the function (Ohio) to
  // the database (Ireland) that Netlify bills by the millisecond: this page took
  // 2.3-2.9 s per render on 30 November, the slowest on the site.
  const [
    categories,
    destinations,
    countries,
    regionGroups,
    facets,
    defaultTier,
    tagCounts,
    t,
    tNav,
    tMap,
    tBusiness,
  ] = await Promise.all([
    getCategories(locale),
    getDestinations(locale),
    getCountriesWithBusinessCounts(),
    getRegionsByCountry(),
    getFacetCounts(),
    getDirectoryDefaultTier(),
    getTripTagCounts(searchCountry),
    getTranslations('directory'),
    getTranslations('nav'),
    getTranslations('map'),
    getTranslations('business'),
  ]);

  // Slugs come from the URL; ids go to the query. An unknown slug simply yields
  // no filter rather than an error, so a stale bookmark degrades to a wider
  // result set instead of a crash.
  const category = categories.find((c) => c.slug === categorySlug);
  const destination = destinations.find((d) => d.slug === destinationSlug);
  const chosenRegion = regionGroups.flatMap((g) => g.regions).find((r) => r.slug === regionSlug);

  // A region from one country and a country filter naming another cannot both
  // be satisfied, and the honest answer to a contradiction is not an empty
  // page. The country wins and the region is dropped, which is what somebody
  // who has just switched from Tanzania to Kenya meant — the stale 'Arusha'
  // still sitting in the second dropdown is not a choice they made. Same rule
  // as an unknown slug directly above: degrade to the wider result set.
  const region =
    chosenRegion && effectiveCountry && chosenRegion.countryCode !== effectiveCountry
      ? undefined
      : chosenRegion;

  // Grouped region options, busiest first inside each group. A reader scanning
  // for somewhere to start is better served by Arusha at the top than by Arusha
  // buried alphabetically between Dar es Salaam and Dodoma.
  const regionsForBar = regionGroups
    .map((group) => ({
      group: group.countryName,
      options: group.regions
        // With a country chosen, only that country's regions are offered.
        .filter((r) => !effectiveCountry || r.countryCode === effectiveCountry)
        .filter((r) => (facets.byRegion.get(r.id) ?? 0) > 0)
        .sort(
          (a, b) =>
            (facets.byRegion.get(b.id) ?? 0) - (facets.byRegion.get(a.id) ?? 0) ||
            a.name.localeCompare(b.name),
        )
        .map((r) => ({ value: r.slug, label: r.name, count: facets.byRegion.get(r.id) ?? 0 })),
    }))
    .filter((group) => group.options.length > 0);

  const hasFilters = Boolean(
    q || countryCode || regionSlug || categorySlug || destinationSlug || rating || verified || anywhere,
  );

  // The visibility tier.
  //
  // Dropped entirely when the visitor typed a search term: someone who types an
  // operator's name must find them whether or not anybody has claimed the
  // listing, or the directory is lying about what it holds. `?all=1` drops it
  // too, which is the button below asking for everything. (`defaultTier` is
  // fetched with everything else at the top.)
  //
  // Also dropped for an activity or a register. Both facts come from the
  // operator registers import, so nearly every operator that carries them is
  // an import stub the default tier hides; asking "who runs balloon safaris?"
  // or "who is on TATO?" and being shown three of them would answer a
  // different question. This is what the retired /operator-registers page
  // showed in full, and the directory now shows it the same way.
  const tier =
    showAll || effectiveQ?.trim() || activity || register ? undefined : defaultTier;

  const searchArgs: Parameters<typeof searchBusinesses>[1] = {
    q: effectiveQ,
    tier,
    countryCode: searchCountry,
    regionId: region?.id,
    categoryId: category?.id,
    destinationId: destination?.id,
    minRating: rating ? Number(rating) : undefined,
    verifiedOnly: verified === '1',
    // Ignored unless it is one of the four. A stale or hand-edited link should
    // return the whole directory, not nothing at all.
    intent: isTripIntent(intentParam) ? intentParam : undefined,
    activity,
    register,
    // Only a value the query knows. An unknown one from a stale link falls
    // back to Recommended rather than ordering by nothing in particular.
    sort: SORTS.includes(sort as (typeof SORTS)[number])
      ? (sort as (typeof SORTS)[number])
      : 'recommended',
    page,
    // §6.8: 24 per page, not 12. Twelve made 219 pages of a 2,618-row
    // directory and put the pagination control twice as often in front of
    // somebody who is scanning.
    perPage: PER_PAGE,
  };
  let results = await searchBusinesses(locale, searchArgs);

  // A trip type or activity nobody in this country has listed yet.
  //
  // Owner's report (24 Nov 2026): choose Kenya, click an activity, and the
  // page is empty. The tags come from Tanzania's operator register and from
  // operators' own words, so most Kenyan, Ugandan and Rwandan operators carry
  // none yet. An empty page tells the traveller there is nobody, which is
  // false: there are hundreds of operators, they just have not said. So the
  // same search runs without the trip type and activity, and the page says
  // plainly what happened and offers to ask them all in one quote request.
  const tripFilter = searchArgs.activity ?? searchArgs.intent;
  let widened = false;
  if (results.items.length === 0 && tripFilter && page === 1) {
    const wider = await searchBusinesses(locale, {
      ...searchArgs,
      activity: undefined,
      intent: undefined,
      tier: showAll || effectiveQ?.trim() || register ? undefined : defaultTier,
    });
    if (wider.items.length > 0) {
      results = wider;
      widened = true;
    }
  }

  // Past the last page: back to the first page of the same search, rather than
  // an empty page that looks like the search found nothing.
  if (results.pastEnd && page > 1) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) {
      if (k === 'page' || v === undefined) continue;
      for (const one of Array.isArray(v) ? v : [v]) query.append(k, one);
    }
    const qs = query.toString();
    redirect(`${getPathname({ href: '/directory', locale })}${qs ? `?${qs}` : ''}`);
  }

  // From the results that were already fetched, so the map cannot show a
  // different set of businesses than the cards below it.
  const chosenCountryName = countryCode
    ? countryName(
        countryCode,
        locale,
        countries.find((c) => c.code === countryCode.toUpperCase())?.name,
      )
    : undefined;

  const pins: Pin[] = results.items.flatMap((b) =>
    b.lat === null || b.lng === null
      ? []
      : [
          {
            id: b.id,
            slug: b.slug,
            name: b.name,
            lat: b.lat,
            lng: b.lng,
            isVerified: b.isVerified,
            tagline: b.tagline,
            precision: b.precision,
            city: b.city,
            href: getPathname({
              href: { pathname: '/business/[slug]', params: { slug: b.slug } },
              locale,
            }),
          },
        ],
  );

  // Preserve every active filter when paging, and land on the results.
  //
  // Without the hash, paging returned the reader to the top of the document:
  // measured at 1440x900, clicking Next from the pagination control moved the
  // scroll position from 1477 back to 0, past the search band, the filters and
  // the map, so reaching the next page's Next button meant scrolling the same
  // 1,600 pixels again. Paging is the one action somebody repeats, which made
  // it the worst place on the site to lose your position.
  //
  // A fragment rather than scroll={false}: staying put would leave the reader
  // looking at the bottom of a page whose first eight cards they had not seen.
  // html already carries scroll-padding-top for the sticky header, so the
  // target clears it without anything new.
  const pageHref = (n: number) => ({
    pathname: '/directory' as const,
    hash: 'directory-results',
    query: {
      ...(q ? { q } : {}),
      // country and region were missing here: paging past page 1 silently
      // dropped them and widened the result set the reader had narrowed.
      ...(countryCode ? { country: countryCode } : {}),
      // region, not regionSlug: a region dropped for conflicting with the
      // country must not come back on page 2.
      ...(region ? { region: region.slug } : {}),
      ...(categorySlug ? { category: categorySlug } : {}),
      ...(destinationSlug ? { destination: destinationSlug } : {}),
      ...(rating ? { rating } : {}),
      ...(verified ? { verified } : {}),
      ...(sort ? { sort } : {}),
      // These four were dropped when paging, so page 2 of "mountain operators"
      // or of the full directory was page 2 of something else.
      ...(isTripIntent(intentParam) ? { intent: intentParam } : {}),
      ...(activity ? { activity } : {}),
      ...(register ? { register } : {}),
      ...(showAll ? { all: '1' } : {}),
      ...(n > 1 ? { page: String(n) } : {}),
    },
  });

  return (
    <>
      {/* A search band rather than a plain heading. This page is reached from a
          search as often as it is browsed to, and arriving at a wall of filters
          with no obvious way to just type is where people bounce back to
          Google. Same component as the homepage hero, carrying the current
          query — a search bar that forgets what was searched makes refining a
          query mean retyping it. */}
      {/* A light band rather than the dark navy one: GetYourGuide and Viator
          keep results pages white, with the photographs as the only colour. */}
      <PageHero
        breadcrumbs={
          <Breadcrumbs
            locale={locale}
            items={[{ label: 'Explore Tanzania', href: '/' }, { label: tNav('directory') }]}
          />
        }
        eyebrow={tNav('directory')}
        title={
          category
            ? destination || chosenCountryName
              ? t('titleCategoryIn', {
                  category: category.name,
                  place: destination?.name ?? chosenCountryName!,
                })
              : t('titleCategory', { category: category.name })
            : destination || chosenCountryName
              ? t('titleIn', { place: destination?.name ?? chosenCountryName! })
              : t('title')
        }
        lead={category?.summary ?? t('subtitle')}
      />

      {/* One column now. The filters used to be an 18rem sidebar standing 715px
          tall, which cost a quarter of the width for the whole scroll and put
          its own submit button below the fold. As a sticky row they cost ~70px
          once, and the listings get the full measure — which is what a
          comparison surface wants, since a wider row fits more of the name,
          place and rating a reader is actually scanning. */}
      <div className="container-page pb-section">
        {/* Above the filter row: the trip comes before the attributes of a
            listing. See the note in intent-chips.tsx. */}
        <IntentChips
          current={isTripIntent(intentParam) ? intentParam : undefined}
          params={sp}
          counts={tagCounts.intents}
          className="pb-3"
        />
        {/* The second level: what the operator actually runs. */}
        <ActivityChips
          intent={isTripIntent(intentParam) ? intentParam : undefined}
          current={activity}
          params={sp}
          counts={tagCounts.activities}
          className="pb-5"
        />

        {/* Only where the tier is actually in play. A search by name ignores
            it by design, and a control explaining a rule that is not running
            would be the page describing itself inaccurately. */}
        {!effectiveQ?.trim() && (
          <ShowAllListings
            showingAll={showAll}
            relaxed={results.tierRelaxed}
            hiddenCount={results.totalWithoutTier ?? results.total}
            params={sp}
            className="mb-5"
          />
        )}

        <div>
          <FilterBar
            categories={categories.map((c) => ({
              value: c.slug,
              label: c.name,
              count: facets.byCategory.get(c.id) ?? 0,
            }))}
            destinations={destinations.map((d) => ({
              value: d.slug,
              label: d.name,
              count: facets.byDestination.get(d.id) ?? 0,
            }))}
            regions={regionsForBar}
            registers={PUBLISHED_REGISTERS.map((value) => ({
              value,
              label: t(`register_${value}`),
            }))}
            sorts={SORTS.map((value) => ({ value, label: t(`sort_${value}`) }))}
            ratings={['4', '4.5'].map((value) => ({
              value,
              label: t('ratingAtLeast', { rating: value }),
            }))}
            anyRated={facets.anyRated}
            total={results.total}
            countries={countries.map((c) => ({
              value: c.code,
              label: countryName(c.code, locale, c.name),
              count: c.businessCount,
            }))}
            current={{
              q,
              country: countryCode?.toUpperCase(),
              region: region?.slug,
              category: categorySlug,
              destination: destinationSlug,
              rating,
              verified,
              register,
              sort,
              anywhere: anywhere ? '1' : undefined,
            }}
          />

          <div className="pt-4">
            <p className="text-label font-semibold text-foreground" aria-live="polite">
              {t('showing', { count: results.total })}
            </p>

            {/*
              Never filter silently. Narrowing someone's results without saying
              so leaves nothing on the page to explain where the rest went, which
              is worse than showing too many — so the inference is stated and the
              way out is one click.
            */}
            {intent && (
              <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="text-muted-foreground">
                  {t('countryInferred', {
                    country: countryName(
                      intent.code,
                      locale,
                      countries.find((c) => c.code === intent.code)?.name,
                    ),
                  })}
                </span>
                <Link
                  href={{ pathname: '/directory', query: { q, anywhere: '1' } }}
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  {t('searchAnywhere')}
                </Link>
              </p>
            )}

            {widened && tripFilter && (
              <div
                role="status"
                className="mt-4 flex flex-col gap-3 rounded-2xl border border-primary/30 bg-primary-subtle p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <p className="text-body-sm">
                  {t('widenedNotice', {
                    what: searchArgs.activity
                      ? tBusiness(`activities.${searchArgs.activity}`)
                      : tBusiness(`intents.${searchArgs.intent ?? 'safari'}`),
                    place: searchArgs.countryCode
                      ? countryName(
                          searchArgs.countryCode,
                          locale,
                          countries.find((c) => c.code === searchArgs.countryCode)?.name,
                        )
                      : t('widenedAnywhere'),
                  })}
                </p>
                <Button asChild size="sm" className="shrink-0">
                  <Link href="/request-quote">{t('widenedCta')}</Link>
                </Button>
              </div>
            )}

            {results.items.length === 0 ? (
              // §6.12's EmptyState, and §7.2 "Empty and loading": one action,
              // and the action is "Clear filters" when there are filters to
              // clear. Offering a quote request to somebody whose filter
              // matched nothing answers a question they did not ask.
              <EmptyState
                className="mt-8"
                title={t('noResults')}
                help={t('noResultsHelp')}
                action={
                  <Button asChild variant={hasFilters ? 'secondary' : 'primary'}>
                    <Link href={hasFilters ? '/directory' : '/request-quote'}>
                      {hasFilters ? t('clearAll') : tNav('requestQuote')}
                    </Link>
                  </Button>
                }
              />
            ) : (
              <>
                {/* This page of results, on a map. It is this page and not the
                    whole directory on purpose: the map answers "where are the
                    ones I am looking at", and 1,330 pins answer nothing. Pins
                    drawn from a town name rather than an address are shown as
                    an area and say so when opened. */}
                {/* Behind a toggle, as on GetYourGuide. Open by default it took
                    ~400px above the first result, so a reader landing here saw a
                    map and no listings. A native <details> needs no JavaScript,
                    and the map only loads once it is opened (PinMap waits until
                    it is on screen). */}
                {pins.length > 0 && (
                  <details className="group mt-4">
                    <summary className="inline-flex cursor-pointer list-none items-center gap-2 rounded-full border bg-card px-4 py-2 text-sm font-semibold shadow-xs transition-colors hover:bg-secondary [&::-webkit-details-marker]:hidden">
                      <MapIcon className="size-4 text-primary" aria-hidden />
                      <span className="group-open:hidden">{tMap('show')}</span>
                      <span className="hidden group-open:inline">{tMap('hide')}</span>
                    </summary>
                    <PinMap
                      className="mt-4"
                      pins={pins}
                      center={null}
                      label={tMap('directoryLabel')}
                    />
                    {/* The count, because a map is read as a complete picture
                        and this one is not. 73 approved listings have nothing
                        to place them by, and they sort near the top of the
                        default view — so a page of twelve can put two pins on
                        the map. Saying which is which costs a line. */}
                    <p className="mt-2 text-xs text-muted-foreground">
                      {tMap('shownOf', {
                        shown: pins.length,
                        total: results.items.length,
                      })}
                    </p>
                  </details>
                )}

                {/* Compact cards, three across even with the filter rail
                    taking a column of the page. A directory is a scan surface:
                    the reader is comparing names and places, and the tagline
                    and day rate that made each card 347px tall are both on the
                    listing they are about to open. */}
                <div
                  id="directory-results"
                  className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
                >
                  {results.items.map((b, i) => (
                    <Fragment key={b.id}>
                      <BusinessCard business={b} size="responsive" />
                      {/* One ad, across the row, after the eighth result: far
                          enough down that the first screen is all listings. */}
                      {i === 7 && <AdSlot surface="directory-feed" className="col-span-full my-2" />}
                    </Fragment>
                  ))}
                </div>

                <Pagination
                  page={results.page}
                  totalPages={results.totalPages}
                  total={results.total}
                  hrefFor={pageHref}
                />
              </>
            )}
          </div>
        </div>
      </div>

      <EndBand />
    </>
  );
}
