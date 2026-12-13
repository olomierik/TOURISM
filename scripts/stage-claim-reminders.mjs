import { pool } from './db.mjs';
import { unsubscribeUrl } from '../lib/outreach/unsubscribe.ts';
import { provenanceFor, reminderBodyFor, reminderSubjectFor } from '../lib/outreach/message.ts';
import { domainMatches } from '../lib/claims/domain-match.ts';

/**
 * Stages claim reminders as drafts. Sends nothing.
 *
 * Who gets one: a live listing that nobody has claimed, whose first outreach
 * email was really delivered (status 'sent' by a real provider, not the console
 * fallback) at least --days ago, to an address that has not bounced or asked to
 * be removed. The reminder goes to the same address the first message went to.
 *
 * At most two reminders per business, ever, and each waits --days (default 14,
 * never fewer than 14) after the last message. Running this twice stages
 * nothing new until that time has passed.
 *
 *   node scripts/stage-claim-reminders.mjs --batch=remind-2026-12 [--days=14] [--limit=200] [--country=TZ]
 *   node scripts/send-claim-reminders.mjs  --batch=remind-2026-12            (dry run)
 *   node scripts/send-claim-reminders.mjs  --batch=remind-2026-12 --confirm
 */

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  }),
);

const batch = args.batch;
const days = Math.max(14, Number(args.days ?? 14));
const limit = Math.max(1, Number(args.limit ?? 200));
const country = args.country ? String(args.country).toUpperCase() : null;

if (!batch || !/^[\w.-]{3,40}$/.test(batch)) {
  console.error('Give a batch name: --batch=remind-2026-12');
  process.exit(1);
}

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://exploretanzania.online';
const REPLY_TO = process.env.OUTREACH_REPLY_TO ?? 'hello@exploretanzania.online';
const KNOWN_SOURCES = new Set(['kato', 'utb', 'gmaps', 'osm', 'tato', 'tlto', 'zato']);

const client = await pool.connect();

try {
  await client.query('begin');

  const { rows } = await client.query(
    `with last_contact as (
       select o.business_id, o.id as outreach_id, o.email, o.source, o.sent_at as first_sent_at,
              greatest(o.sent_at, coalesce(max(r.sent_at), o.sent_at)) as last_sent_at,
              count(r.id)::int as reminders
         from operator_outreach o
         left join operator_claim_reminders r
                on r.business_id = o.business_id and r.status in ('draft', 'queued', 'sent')
        where o.status = 'sent'
          and o.provider is not null and o.provider <> 'console'
          and o.sent_at is not null
        group by o.business_id, o.id, o.email, o.source, o.sent_at
     )
     select b.id, b.slug, b.name, b.website, b.country_code,
            lc.outreach_id, lc.email, lc.source, lc.first_sent_at, lc.reminders
       from last_contact lc
       join businesses b on b.id = lc.business_id
      where b.owner_id is null
        and b.status = 'approved'
        and b.deleted_at is null
        and ($1::text is null or b.country_code = $1)
        and lc.reminders < 2
        and lc.last_sent_at <= now() - make_interval(days => $2)
        and not exists (select 1 from outreach_suppressions s where s.email = lower(trim(lc.email)) or s.email = lc.email)
        and not exists (
          select 1 from operator_claim_reminders r
           where r.business_id = b.id and r.status in ('draft', 'queued')
        )
      order by lc.first_sent_at, b.name
      limit $3`,
    [country, days, limit],
  );

  let staged = 0;
  const unknown = [];
  for (const b of rows) {
    if (!KNOWN_SOURCES.has(b.source)) {
      // The reminder names where the listing came from, like the first message.
      // If that cannot be said truthfully, it is not sent.
      unknown.push(b.slug);
      continue;
    }
    const reminderNumber = b.reminders + 1;
    const body = reminderBodyFor({
      businessName: b.name,
      claimUrl: `${SITE}/business/${b.slug}/claim`,
      provenance: provenanceFor(b.source),
      instantVerify: Boolean(b.website) && domainMatches(b.website, b.email),
      firstSentOn: new Date(b.first_sent_at).toLocaleDateString('en-GB', {
        day: 'numeric', month: 'long', year: 'numeric',
      }),
      reminderNumber,
      removalEmail: REPLY_TO,
      unsubscribeUrl: unsubscribeUrl(b.email, SITE),
    });
    await client.query(
      `insert into operator_claim_reminders
         (business_id, outreach_id, email, reminder_number, batch, status, subject, body)
       values ($1, $2, $3, $4, $5, 'draft', $6, $7)`,
      [b.id, b.outreach_id, b.email, reminderNumber, batch, reminderSubjectFor(b.name), body],
    );
    staged += 1;
  }

  if (staged === 0) {
    console.log(`Nothing to remind yet (first message sent at least ${days} days ago, under 2 reminders, unclaimed).`);
    if (unknown.length) console.log(`  ${unknown.length} left out because their source could not be named.`);
    await client.query('rollback');
  } else {
    await client.query('commit');
    console.log(`\n  Staged ${staged} reminders in batch "${batch}".`);
    if (unknown.length) console.log(`  ${unknown.length} left out because their source could not be named: ${unknown.slice(0, 10).join(', ')}`);
    console.log(`\n  Nothing has been sent. To send:`);
    console.log(`    node scripts/send-claim-reminders.mjs --batch=${batch}            (dry run)`);
    console.log(`    node scripts/send-claim-reminders.mjs --batch=${batch} --confirm\n`);

    const { rows: sample } = await client.query(
      `select email, subject, body from operator_claim_reminders where batch = $1 order by created_at limit 1`,
      [batch],
    );
    console.log('  ---- first draft, in full ----\n');
    console.log(`  To: ${sample[0].email}\n  Subject: ${sample[0].subject}\n`);
    console.log(sample[0].body.split('\n').map((l) => `  ${l}`).join('\n'));
    console.log('');
  }
} catch (err) {
  await client.query('rollback');
  console.error('Staging failed, nothing written:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
