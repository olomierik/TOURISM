'use server';

import { revalidatePath } from 'next/cache';
import { getLocale } from 'next-intl/server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { slugify } from '@/lib/format';
import { sendReviewInvite } from '@/lib/reviews/invite';
import { contentLocale, type Locale } from '@/i18n/routing';
import { isTripActivity, isTripIntent } from '@/lib/taxonomy/trip';
import type { Enums } from '@/lib/supabase/database.types';

export type DashboardState = {
  error?: 'generic' | 'nameRequired' | 'slugTaken' | 'notAllowed' | 'alreadyRequested';
  success?: boolean;
};

/**
 * Moves one lead through the owner's pipeline.
 *
 * Goes through the cookie-bound client so RLS decides whether this owner may
 * touch this row, and the lead_businesses_guard_fields trigger blocks any
 * attempt to rewrite rank, match_reason or sent_at. Nothing here re-implements
 * either check.
 */
export async function updateLeadStatus(
  leadBusinessId: string,
  status: Enums<'lead_business_status'>,
  extra: { quotedAmount?: number; quotedCurrency?: string; declineReason?: string } = {},
): Promise<DashboardState> {
  const supabase = await createClient();

  const { error } = await supabase
    .from('lead_businesses')
    .update({
      status,
      quoted_amount: extra.quotedAmount ?? null,
      quoted_currency: extra.quotedCurrency ?? null,
      decline_reason: extra.declineReason ?? null,
    })
    .eq('id', leadBusinessId);

  if (error) {
    console.error('[dashboard] lead status update failed', error.message);
    return { error: 'generic' };
  }

  // A won enquiry means the traveller is travelling with this operator: invite
  // them to review it, once, with a "Verified traveller" mark.
  if (status === 'won') await sendReviewInvite(leadBusinessId);

  revalidatePath('/dashboard/leads');
  revalidatePath('/dashboard');
  return { success: true };
}

/**
 * Marks a lead as opened.
 *
 * Separate from updateLeadStatus because it fires on view rather than on an
 * explicit action, and must never overwrite a status the owner already set —
 * opening a lead you have already quoted should not reset it to "viewed".
 */
export async function markLeadViewed(leadBusinessId: string): Promise<void> {
  const supabase = await createClient();
  await supabase
    .from('lead_businesses')
    .update({ status: 'viewed' })
    .eq('id', leadBusinessId)
    .eq('status', 'sent');
}

/** Creates the owner's business. One per owner; the form is hidden once one exists. */
/**
 * A website address as somebody actually types it.
 *
 * Operators write "exploretanzania.online", not "https://exploretanzania.online",
 * and a bare domain stored verbatim becomes a link the browser resolves against
 * the current page — /dashboard/exploretanzania.online, a 404 on our own site
 * rather than a visit to theirs. Anything without a host is dropped instead of
 * stored as a link that goes nowhere.
 */
function normaliseUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return url.hostname.includes('.') ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function createBusiness(
  _prev: DashboardState,
  formData: FormData,
): Promise<DashboardState> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: 'notAllowed' };

  const name = String(formData.get('name') ?? '').trim();
  if (!name) return { error: 'nameRequired' };

  // Owners edit the content readers see; on a Swahili interface that is English for now.
  const locale = contentLocale((await getLocale()) as Locale);

  // Slugs are global and permanent-ish, so collisions are resolved once here
  // rather than surfacing as a constraint violation the user cannot act on.
  const admin = createAdminClient();
  const base = slugify(name) || 'business';
  let slug = base;
  for (let n = 2; n < 50; n++) {
    const { data: taken } = await admin
      .from('businesses')
      .select('id')
      .eq('slug', slug)
      .maybeSingle();
    if (!taken) break;
    slug = `${base}-${n}`;
  }

  // From a hidden field, so bounded before it is trusted — see the profile
  // update for the same treatment.
  const cLat = Number(formData.get('latitude'));
  const cLng = Number(formData.get('longitude'));
  const createPinned =
    String(formData.get('locationPrecision') ?? '') === 'exact' &&
    Number.isFinite(cLat) && Number.isFinite(cLng) &&
    cLat >= -90 && cLat <= 90 && cLng >= -180 && cLng <= 180 &&
    !(cLat === 0 && cLng === 0);
  const createLat = createPinned ? cLat : null;
  const createLng = createPinned ? cLng : null;

  const { data: business, error } = await supabase
    .from('businesses')
    .insert({
      owner_id: user.id,
      name,
      slug,
      // 'draft' is the only status an owner may create in; publication is an
      // admin review decision, enforced again by RLS and by a trigger.
      status: 'draft',
      email: String(formData.get('email') ?? '').trim() || null,
      phone: String(formData.get('phone') ?? '').trim() || null,
      whatsapp: String(formData.get('whatsapp') ?? '').trim() || null,
      website: normaliseUrl(String(formData.get('website') ?? '')),
      city: String(formData.get('city') ?? '').trim() || null,
      // Asked for at sign-up, because a listing that arrives already placed
      // never needs chasing later — and 408 of the imported ones did. 73 of
      // those still cannot be placed by any rule. Same
      // pairing rule as the profile update: both coordinates and the precision,
      // or none of the three. The column is checked by a constraint, so a
      // half-set position is rejected rather than stored.
      ...(createLat !== null && createLng !== null
        ? { latitude: createLat, longitude: createLng, location_precision: 'exact' as const }
        : {}),
    })
    .select('id')
    .single();

  if (error || !business) {
    console.error('[dashboard] business create failed', error?.message);
    return { error: 'generic' };
  }

  // Always a row, even with no tagline: the public page joins on the
  // translation for its language, so a listing approved with none would 404.
  const tagline = String(formData.get('tagline') ?? '').trim();
  await supabase
    .from('business_translations')
    .insert({ business_id: business.id, locale, tagline: tagline || null });

  revalidatePath('/dashboard');
  return { success: true };
}

/** Updates the owner's business profile and its translation for one locale. */
export async function updateBusiness(
  _prev: DashboardState,
  formData: FormData,
): Promise<DashboardState> {
  const supabase = await createClient();
  const businessId = String(formData.get('businessId') ?? '');
  if (!businessId) return { error: 'generic' };

  // Owners edit the content readers see; on a Swahili interface that is English for now.
  const locale = contentLocale((await getLocale()) as Locale);

  const numOrNull = (key: string) => {
    const raw = String(formData.get(key) ?? '').trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };

  // Read once, and swap an inverted pair rather than rejecting the whole save.
  // Someone typing the high figure into the low box has made an obvious slip,
  // and losing their other edits over it would be the wrong response.
  let dayRateLow = numOrNull('dayRateLow');
  let dayRateHigh = numOrNull('dayRateHigh');
  if (dayRateLow !== null && dayRateHigh !== null && dayRateLow > dayRateHigh) {
    [dayRateLow, dayRateHigh] = [dayRateHigh, dayRateLow];
  }

  // status, tier, is_verified and owner_id are deliberately absent. RLS gates the
  // row but not individual columns, so the businesses_guard_privileged_fields
  // trigger is what actually refuses them — omitting them here keeps the intent
  // obvious rather than relying on the reader to know that.

  // A coordinate arrives from a hidden field, so it is treated as untrusted:
  // parsed, bounded, and dropped as a pair if either half fails. The
  // both-zero case is the one that matters in practice — an empty hidden
  // field parses to 0, and 0,0 is a real point in the Atlantic that would
  // otherwise be written to the row as a position. Latitude 0 on its own is
  // kept: the equator runs through this directory's coverage.
  const rawLat = Number(formData.get('latitude'));
  const rawLng = Number(formData.get('longitude'));
  const validPin =
    Number.isFinite(rawLat) && Number.isFinite(rawLng) &&
    rawLat >= -90 && rawLat <= 90 && rawLng >= -180 && rawLng <= 180 &&
    !(rawLat === 0 && rawLng === 0);
  const pinnedLat = validPin ? rawLat : null;
  const pinnedLng = validPin ? rawLng : null;

  const { error } = await supabase
    .from('businesses')
    .update({
      name: String(formData.get('name') ?? '').trim(),
      legal_name: String(formData.get('legalName') ?? '').trim() || null,
      email: String(formData.get('email') ?? '').trim() || null,
      phone: String(formData.get('phone') ?? '').trim() || null,
      whatsapp: String(formData.get('whatsapp') ?? '').trim() || null,
      website: String(formData.get('website') ?? '').trim() || null,
      address: String(formData.get('address') ?? '').trim() || null,
      city: String(formData.get('city') ?? '').trim() || null,
      country_code: String(formData.get('countryCode') ?? 'TZ').slice(0, 2).toUpperCase(),
      founded_year: numOrNull('foundedYear'),
      team_size: numOrNull('teamSize'),
      license_number: String(formData.get('licenseNumber') ?? '').trim() || null,
      associations: String(formData.get('associations') ?? '').trim() || null,
      // Both or neither. A one-sided range renders as "$400 – " and the
      // database constraint would reject it anyway, so the form is the place
      // to turn a half-filled pair into an empty one.
      day_rate_low: dayRateLow !== null && dayRateHigh !== null ? dayRateLow : null,
      day_rate_high: dayRateLow !== null && dayRateHigh !== null ? dayRateHigh : null,
      // Coordinates the operator pinned from their own device. Both or
      // neither — a database constraint pairs latitude with precision, and a
      // half-set position would be a listing on a map at the equator.
      ...(pinnedLat !== null && pinnedLng !== null
        ? {
            latitude: pinnedLat,
            longitude: pinnedLng,
            // 'exact' only when the form says the operator actually pinned it.
            // Anything else keeps whatever precision the row already had,
            // because relabelling a city centroid as exact turns a guess into
            // a distance shown to travellers.
            ...(String(formData.get('locationPrecision') ?? '') === 'exact'
              ? { location_precision: 'exact' as const }
              : {}),
          }
        : {}),
    })
    .eq('id', businessId);

  if (error) {
    console.error('[dashboard] business update failed', error.message);
    return { error: 'generic' };
  }

  const { error: trError } = await supabase.from('business_translations').upsert(
    {
      business_id: businessId,
      locale,
      tagline: String(formData.get('tagline') ?? '').trim() || null,
      short_description: String(formData.get('shortDescription') ?? '').trim() || null,
      description: String(formData.get('description') ?? '').trim() || null,
    },
    { onConflict: 'business_id,locale' },
  );

  if (trError) {
    console.error('[dashboard] translation upsert failed', trError.message);
    return { error: 'generic' };
  }

  // Categories and destinations decide where this listing can be found at all.
  // Without them a business is reachable only by its own URL and by the
  // unfiltered directory — it cannot appear on a category page, a destination
  // page, or any of the category x destination pages that carry the commercial
  // search traffic. Every listing created before this was saved that way.
  const categoryIds = formData.getAll('categoryIds').map(String).filter(Boolean);
  const destinationIds = formData.getAll('destinationIds').map(String).filter(Boolean);

  // The primary category, read before the rows are replaced. The replace used
  // to insert every category without it, so the first save on any listing wiped
  // the primary that the import had set — and the category pages rank a lodge
  // that also runs game drives apart from a tour operator by it (see
  // demoteSafariOperators in lib/queries/businesses.ts). It is kept while still
  // ticked; a single category is primary by definition; several with no prior
  // primary record none, rather than guess from the order of the checkboxes.
  const { data: primaryRow } = await supabase
    .from('business_categories')
    .select('category_id')
    .eq('business_id', businessId)
    .eq('is_primary', true)
    .maybeSingle();
  const primaryCategory = categoryIds.includes(primaryRow?.category_id ?? '')
    ? primaryRow!.category_id
    : categoryIds.length === 1
      ? categoryIds[0]
      : null;

  // Replace rather than merge: the form submits the complete intended set, so an
  // unchecked box has to remove the row it used to represent.
  const [{ error: catDelErr }, { error: destDelErr }] = await Promise.all([
    supabase.from('business_categories').delete().eq('business_id', businessId),
    supabase.from('business_destinations').delete().eq('business_id', businessId),
  ]);

  if (catDelErr || destDelErr) {
    console.error('[dashboard] taxonomy clear failed', catDelErr?.message ?? destDelErr?.message);
    return { error: 'generic' };
  }

  if (categoryIds.length) {
    const { error } = await supabase.from('business_categories').insert(
      categoryIds.map((category_id) => ({
        business_id: businessId,
        category_id,
        is_primary: category_id === primaryCategory,
      })),
    );
    if (error) {
      console.error('[dashboard] category link failed', error.message);
      return { error: 'generic' };
    }
  }

  if (destinationIds.length) {
    const { error } = await supabase.from('business_destinations').insert(
      // The first selection is the primary one, which is what destination pages
      // rank on when a business serves several.
      destinationIds.map((destination_id, i) => ({
        business_id: businessId,
        destination_id,
        is_primary: i === 0,
      })),
    );
    if (error) {
      console.error('[dashboard] destination link failed', error.message);
      return { error: 'generic' };
    }
  }

  // The two descriptive levels from migration 074 — the trip this operator is
  // for, and the specific things they run on it. 074 anticipated them being set
  // here (`source` documents 'owner' as "set in the dashboard") and the RLS
  // policy already permits it, but no form ever offered them: all 842 rows in
  // business_activities came from the register importer and not one from an
  // operator, so every listing claimed only what a register happened to say.
  //
  // Unlike categories and destinations these are allowed to be empty. An
  // operator who runs no balloon flights is not misconfigured.
  const intentValues = formData.getAll('intents').map(String).filter(isTripIntent);
  const activityValues = formData.getAll('activities').map(String).filter(isTripActivity);

  // Filtered against the enum rather than passed through: a value the enum does
  // not know would fail the insert and lose the whole save, including the parts
  // that already succeeded above.
  const [{ data: priorIntents }, { data: priorActivities }] = await Promise.all([
    supabase.from('business_intents').select('intent, source').eq('business_id', businessId),
    supabase.from('business_activities').select('activity, source').eq('business_id', businessId),
  ]);

  // `source` exists so a wrong claim can be traced to whoever made it. Writing
  // 'owner' across every surviving row because someone saved this form to
  // change their phone number would erase that for values they never looked at,
  // so a value that was already there keeps the source it arrived with and only
  // a newly ticked one is attributed to the operator.
  const sourceFor = (prior: Map<string, string>, value: string) => prior.get(value) ?? 'owner';
  const intentSources = new Map((priorIntents ?? []).map((r) => [r.intent as string, r.source]));
  const activitySources = new Map(
    (priorActivities ?? []).map((r) => [r.activity as string, r.source]),
  );

  const [{ error: intentDelErr }, { error: activityDelErr }] = await Promise.all([
    supabase.from('business_intents').delete().eq('business_id', businessId),
    supabase.from('business_activities').delete().eq('business_id', businessId),
  ]);

  if (intentDelErr || activityDelErr) {
    console.error(
      '[dashboard] trip taxonomy clear failed',
      intentDelErr?.message ?? activityDelErr?.message,
    );
    return { error: 'generic' };
  }

  if (intentValues.length) {
    const { error } = await supabase.from('business_intents').insert(
      intentValues.map((intent) => ({
        business_id: businessId,
        intent,
        source: sourceFor(intentSources, intent),
      })),
    );
    if (error) {
      console.error('[dashboard] intent link failed', error.message);
      return { error: 'generic' };
    }
  }

  if (activityValues.length) {
    const { error } = await supabase.from('business_activities').insert(
      activityValues.map((activity) => ({
        business_id: businessId,
        activity,
        source: sourceFor(activitySources, activity),
      })),
    );
    if (error) {
      console.error('[dashboard] activity link failed', error.message);
      return { error: 'generic' };
    }
  }

  revalidatePath('/dashboard/profile');
  revalidatePath('/dashboard');
  // The directory, category and destination pages are statically generated, so
  // a change to where this listing belongs is invisible until they revalidate.
  revalidatePath('/', 'layout');
  return { success: true };
}

/** Submits a draft business for admin review. */
export async function submitForReview(businessId: string): Promise<DashboardState> {
  const supabase = await createClient();

  // draft -> pending is the one status transition an owner is permitted; the
  // trigger refuses anything else, so this needs no additional guard.
  const { error } = await supabase
    .from('businesses')
    .update({ status: 'pending' })
    .eq('id', businessId)
    .in('status', ['draft', 'rejected']);

  if (error) {
    console.error('[dashboard] submit for review failed', error.message);
    return { error: 'notAllowed' };
  }

  revalidatePath('/dashboard');
  return { success: true };
}
