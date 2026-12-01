// The checker that runs on every card just before it is stored (src/detection/check.ts), and the
// one for suggestions (src/detectors/check.ts). Numbers here, never inline.

// A card that says a charge "recurs" rests on at least this many charges of one merchant. Two is
// the least the recurring rule itself accepts (a known plan, charged a month apart).
export const CHECK_RECURRING_MIN_CHARGES = 2;
// The gaps between those charges are real intervals: at least a week, and no more than a year
// and a bit (a yearly plan).
export const CHECK_RECURRING_MIN_GAP_DAYS = 5;
export const CHECK_RECURRING_MAX_GAP_DAYS = 400;
// A saving of a year is no more than this many years of what the thing costs a year...
export const CHECK_SAVING_MAX_YEARS_OF_COST = 1;
// ...and money in cents rounds: a figure may differ from its evidence by this much.
export const CHECK_ROUNDING_CENTS = 100;
// A suggestion that "saves" money is no more than this many years of everything the person pays out
// (their charges, annualised from the days they cover). Not 1: a year's pace of a short history
// rounds its months (a 45-day statement of fees is one month, twelve times over, against 8.1 years'
// worth of days), up to about one and a half times; a card that promises ten times what they spend
// is still caught.
export const CHECK_SAVING_MAX_SHARE_OF_OUTFLOW = 2;
// A deduction's worth in tax is at most the deduction at the top federal rate (the student loan
// interest card: founder case 3, a saving larger than the person's whole tax).
export const CHECK_DEDUCTION_TOP_RATE = 0.37;
// A trial and a double charge each rest on exactly this many charges.
export const CHECK_PAIR_CHARGES = 2;
// A year's pace of what was paid in a month's data is at most this many times it.
export const CHECK_MONTHS_PER_YEAR = 12;
// Days in a year, for the pace the charges themselves show.
export const CHECK_DAYS_PER_YEAR = 365;
