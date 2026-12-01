// Investing for the family (spec step 213, demo advice): a child's custodial account, a Roth
// IRA for a teenager with earned income, and gifts into a child's college fund through a
// share link. FOR REVIEW: ESTIMATE TO VERIFY each year.

export const CUSTODIAL_NOTE =
  "A custodial account belongs to the child: it can't be taken back, and it counts more against financial aid than a parent's 529.";
export const CUSTODIAL_FUND = "KTSIX";

// Gifts: the most one person can give a child in a year without filing a gift tax return.
export const GIFT_ANNUAL_EXCLUSION_CENTS = 1_900_000;
// A link takes at most this many gifts, each at most the exclusion.
export const GIFT_MAX_PER_LINK = 25;
export const GIFT_MIN_CENTS = 500;

export const TOKEN_BYTES = 18;
