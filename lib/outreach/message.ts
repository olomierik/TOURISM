// Relative with the extension: stage-outreach.mjs imports this file as plain node.
import { CLAIM_INVITE_DAYS } from '../claims/invite-token.ts';

/**
 * The message that tells an operator their listing exists.
 *
 * This is the highest-risk text on the site. 400+ real businesses will read it,
 * many of them members of associations that circulate warnings about exactly
 * this kind of email, and the difference between "a directory listed us and told
 * us plainly" and "a directory scraped us and pretended we signed up" is entirely
 * in the wording.
 *
 * Four rules, all of which cost conversions and are worth it:
 *
 *  1. Say where the data came from, in the first two sentences, naming the
 *     actual register. Anyone who has to ask has already decided what we are.
 *  2. Never imply endorsement, membership, partnership or a rating.
 *  3. Put removal above the claim link, not in a footer. A removal offer buried
 *     under a call to action is a dark pattern wearing a compliance hat.
 *  4. Do not promise traffic. There have been 24 page views and zero leads. An
 *     email promising exposure we cannot deliver is the one that gets forwarded
 *     to TATO with a comment attached.
 *
 * English throughout: KATO's and the UTB's registers are published in English,
 * these addresses were given to those regulators in English, and business
 * correspondence across all four countries is conducted in it. Guessing at
 * Swahili or Kinyarwanda for a first contact would read as automation, which is
 * the impression this message most needs to avoid.
 */

export type OutreachInput = {
  businessName: string;
  claimUrl: string;
  /** How the listing got here, in words an operator would recognise. */
  provenance: string;
  /** The listing's published address sits on its own domain, so the fast route is open. */
  instantVerify: boolean;
  /** ISO country of the listing. The brand says Tanzania; three quarters of the listings are not. */
  countryCode: string | null;
  contactEmail: string;
  removalEmail: string;
  /** One-click removal. The header version of the same promise. */
  unsubscribeUrl?: string;
};

/** Where a listing came from, said plainly enough to be checked. */
export function provenanceFor(source: string | null | undefined): string {
  switch (source) {
    case 'kato':
      return 'the public members directory of the Kenya Association of Tour Operators';
    case 'utb':
      return 'the Uganda Tourism Board’s public register of licensed operators';
    case 'gmaps':
      return 'your public Google Maps business listing';
    case 'tato':
      return 'the public member list of the Tanzania Association of Tour Operators (TATO)';
    case 'tlto':
      return 'the public member directory of Tanzania Local Tour Operators (TLTO)';
    case 'zato':
      return 'the public member list of the Zanzibar Association of Tour Operators (ZATO)';
    case 'osm':
      // Two thirds of the directory came from here, and every one of those
      // drafts previously said 'licensing records' — which would have been the
      // first checkable claim in the email, and false. Name the database the
      // way a mapper would recognise it, and credit it: ODbL asks for the
      // attribution anyway, and it doubles as the proof we are not inventing.
      return 'OpenStreetMap, the public map database that anyone can edit (© OpenStreetMap contributors)';
    default:
      // Deliberately vague, because a specific register we cannot name is a
      // lie. stage-outreach refuses to draft a row that lands here, so this
      // string should never reach an operator — it is the backstop, not a
      // fallback we rely on.
      return 'public map and business directory data';
  }
}

export function subjectFor(businessName: string): string {
  // No urgency, no "action required", no first-name familiarity. Those are the
  // markers of the genre this message needs to not belong to.
  return `${businessName} is listed on Explore Tanzania — claim or remove it`;
}

export function bodyFor(input: OutreachInput): string {
  const { businessName, claimUrl, provenance, instantVerify, removalEmail, countryCode,
    unsubscribeUrl } = input;

  // The sender gives every message its own claim link (claim_invites): it went
  // only to this address, so opening it is the proof. It stops working after
  // 30 days, and the second sentence says what works then — stated as a
  // condition, because the domain route only fires for an address on the
  // listing's own domain.
  const afterwards = instantVerify
    ? `After that, signing in with any address at your own domain does the same.`
    : `After that, we can confirm it by sending a short code to this address instead.`;
  const verifyLine = `The link above was made for this address only. It works once, for ${CLAIM_INVITE_DAYS} days: open it, sign in or create an account, and the listing is confirmed as yours, with no code to type. ${afterwards}`;

  // The name is a fair question when we are writing to Nairobi or Kigali, and
  // it is better answered before it is asked than defended afterwards.
  const nameAside =
    countryCode && countryCode !== 'TZ'
      ? ` The name is historical — we started in Tanzania and now cover Kenya, Uganda and Rwanda as well.`
      : ``;

  return [
    `Hello,`,
    ``,
    `We have listed ${businessName} on Explore Tanzania, a directory of East African tour operators, lodges and guides.${nameAside} We built the listing from ${provenance}. You did not sign up for it and we are not claiming any connection to you — we are writing because it seems wrong to list a business without telling it.`,
    ``,
    `If you would rather not be listed, reply to this message with "remove" and we will delete the listing. No reason needed, nothing to fill in, and we will not write to you again.`,
    ``,
    `If you would like it, you can take control of the listing here:`,
    ``,
    `  ${claimUrl}`,
    ``,
    `${verifyLine} Once it is yours, you can correct anything we got wrong, add photographs and set which destinations you cover. It is free, and it stays free.`,
    ``,
    `Being straight with you about where this stands: the site is new. Traffic is small and we have not sent anyone an enquiry yet. We are not promising you bookings — we are telling you a listing exists and giving you the choice of what happens to it.`,
    ``,
    `Questions or corrections: ${removalEmail}`,
    // A link as well as the reply, because a mail client can see a link. The
    // reply stays first in the message: it is the option that reaches a person,
    // and it is what somebody who wants the listing gone entirely should use.
    ...(unsubscribeUrl
      ? [``, `Or remove yourself in one click: ${unsubscribeUrl}`]
      : []),
    ``,
    `— Explore Tanzania`,
    `https://www.exploretanzania.online`,
  ].join('\n');
}

/**
 * The reminder, for an operator who was sent the first message and has not
 * claimed or asked to be removed. scripts/stage-claim-reminders.mjs, at most
 * twice per business and at least 14 days apart.
 *
 * It keeps the first message's rules. It says again where the listing came
 * from, because a reminder is often the first of the two that gets read. It
 * puts removal above the claim link, and it promises no traffic. It adds only
 * the date of the first message, so nobody has to search for it.
 */
export type ReminderInput = {
  businessName: string;
  claimUrl: string;
  provenance: string;
  instantVerify: boolean;
  /** "2 November 2026": the day the first message went. */
  firstSentOn: string;
  /** 1 or 2. The second says plainly that it is the last. */
  reminderNumber: number;
  removalEmail: string;
  unsubscribeUrl?: string;
};

export function reminderSubjectFor(businessName: string): string {
  return `Your Explore Tanzania listing for ${businessName} is still unclaimed`;
}

export function reminderBodyFor(input: ReminderInput): string {
  const { businessName, claimUrl, provenance, instantVerify, firstSentOn, reminderNumber,
    removalEmail, unsubscribeUrl } = input;

  const afterwards = instantVerify
    ? `After that, signing in with any address at your own domain does the same.`
    : `After that, we can confirm it by sending a short code to this address instead.`;
  const last = reminderNumber >= 2
    ? `This is the last time we will write about it. If we hear nothing, the listing simply stays as it is.`
    : `We will write once more at most, and then not again.`;

  return [
    `Hello,`,
    ``,
    `On ${firstSentOn} we wrote to say that ${businessName} is listed on Explore Tanzania, a directory of East African tour operators, lodges and guides. We built the listing from ${provenance}. Nobody has claimed it yet, so we are writing once more in case the first message was missed.`,
    ``,
    `If you would rather not be listed, reply with "remove" and we will delete the listing and not write again.`,
    ``,
    `If you would like it, you can take control of it here:`,
    ``,
    `  ${claimUrl}`,
    ``,
    `The link was made for this address only. It works once, for ${CLAIM_INVITE_DAYS} days: open it, sign in or create an account, and the listing is yours, with no code to type. ${afterwards} Once it is yours, you can correct anything we got wrong, add photographs and choose the destinations you cover. It is free and stays free.`,
    ``,
    `The site is still new and we are not promising you bookings. ${last}`,
    ``,
    `Questions or corrections: ${removalEmail}`,
    ...(unsubscribeUrl ? [``, `Or remove yourself in one click: ${unsubscribeUrl}`] : []),
    ``,
    `— Explore Tanzania`,
    `https://www.exploretanzania.online`,
  ].join('\n');
}
