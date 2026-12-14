-- ===========================================================================
-- 099 — Reminding unclaimed operators that their listing is waiting
--
-- 13 December 2026. The first outreach email (operator_outreach) goes once per
-- business. Most operators who received it have not claimed, and the owner
-- asked for a way to remind them. This is that reminder, kept deliberately
-- small:
--
--   * Its own table, like operator_contact_reports (092), because nine files
--     rely on operator_outreach having one row per business.
--   * At most two reminders per business, ever (reminder_number 1 or 2), and
--     the stager waits at least 14 days after the previous message.
--   * Only to an address that was actually sent the first message by a real
--     provider and has not bounced, asked to be removed, or claimed since.
--   * A suppressed address can never be queued or sent, enforced here as it is
--     for operator_outreach.
--   * Born 'draft'. Nothing leaves without scripts/send-claim-reminders.mjs
--     --confirm.
-- ===========================================================================
begin;

create table if not exists operator_claim_reminders (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references businesses (id) on delete cascade,
  outreach_id     uuid references operator_outreach (id) on delete set null,
  email           text not null,
  reminder_number smallint not null check (reminder_number in (1, 2)),
  batch           text not null,
  status          outreach_status not null default 'draft',
  subject         text not null,
  body            text not null,
  provider        text,
  provider_ref    text,
  error           text,
  queued_at       timestamptz,
  sent_at         timestamptz,
  created_at      timestamptz not null default now(),
  unique (business_id, reminder_number),
  constraint operator_claim_reminders_email_shape check (email like '%_@_%.__%')
);

comment on table operator_claim_reminders is
  'Up to two reminders per unclaimed business after the first outreach email. Staged as drafts by scripts/stage-claim-reminders.mjs; sent only by scripts/send-claim-reminders.mjs with --confirm.';

create index if not exists operator_claim_reminders_batch
  on operator_claim_reminders (batch, status);

create or replace function operator_claim_reminders_respect_suppression()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('queued', 'sent')
     and exists (select 1 from outreach_suppressions s where s.email = lower(trim(new.email)) or s.email = new.email)
  then
    new.status := 'skipped';
    new.error  := 'suppressed';
    new.queued_at := null;
    new.sent_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists operator_claim_reminders_respect_suppression on operator_claim_reminders;
create trigger operator_claim_reminders_respect_suppression
  before insert or update on operator_claim_reminders
  for each row execute function operator_claim_reminders_respect_suppression();

alter table operator_claim_reminders enable row level security;
drop policy if exists operator_claim_reminders_admin on operator_claim_reminders;
create policy operator_claim_reminders_admin on operator_claim_reminders
  for all to authenticated using (is_admin()) with check (is_admin());

commit;
