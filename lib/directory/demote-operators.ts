/**
 * Category pages where a business also tagged as a safari operator is listed
 * after the businesses that are not (see demoteSafariOperators in
 * lib/queries/businesses.ts). The categories a traveller opens to find a place
 * — to sleep, to eat, to hire a car — and not the ones where an operator is a
 * legitimate answer (activities, tour guides).
 */
export const DEMOTES_OPERATORS: ReadonlySet<string> = new Set(['hotels', 'restaurants', 'car-rental']);
