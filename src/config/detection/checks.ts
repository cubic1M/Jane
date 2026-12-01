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
// A suggestion that "saves" money is no more than a year of everything the person pays out: the
// loosest bound that is still never true of a card that promises more than they spend.
export const CHECK_SAVING_MAX_SHARE_OF_OUTFLOW = 1;
// A deduction's worth in tax is at most the deduction at the top federal rate (the student loan
// interest card: founder case 3, a saving larger than the person's whole tax).
export const CHECK_DEDUCTION_TOP_RATE = 0.37;
// A trial and a double charge each rest on exactly this many charges.
export const CHECK_PAIR_CHARGES = 2;
// A year's pace of what was paid in a month's data is at most this many times it.
export const CHECK_MONTHS_PER_YEAR = 12;
