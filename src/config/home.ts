// What the home dashboard shows.

// Where signed-in users go after sign-in: the home hub with the chat docked beside it
// (docs/design/home-hub.md; it was the chat, spec step 81). /chat and /home send people
// without accounts to /connect. Linking the demo bank and Try Jane still open the chat
// itself, where Jane says hello.
export const HOME_PATH = "/home";

// "Coming up" on Today (spec step 79): deadlines in the next this-many days (a month, including
// the same date next month). Its bills are billsNextMonth's (src/detection/forecast.ts), the one
// month window /bills and the low balance card use. Nothing caps the rows: a cap drawn from the
// rows once cut the count and the total with them.
export const COMING_UP_DAYS = 31;
// How many of those rows are drawn or listed in words at once: the count and the total say them
// all, and "and N more" with a link to /bills says the rest.
export const COMING_UP_DRAWN = 7;
// Deadlines listed under the bills in the chat's answer (they are not in its count or total).
export const COMING_UP_DEADLINES_DRAWN = 3;

// The first-weeks checklist shows for this many days after signing up, until every item
// is done or the person hides it.
export const CHECKLIST_DAYS = 28;
// "Look at your cards" is done after this many decisions (yes, no or do it myself).
export const CHECKLIST_CARDS_TO_REVIEW = 3;
