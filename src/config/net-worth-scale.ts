// The net worth line's vertical scale when one big jump would flatten the small steps (founder,
// Nov 28: "9 dollar spending and 138 looks the same because compared to networth it's only like a
// flat line"). One dollars-per-pixel rate for the whole chart, so a $138 step is always 15 times a
// $9 step; the only exception is a big EMPTY gap between the values in view (the stretch of
// dollars the jump crosses, where no day's net worth sits), drawn shorter than its dollars.
// The maths is src/components/hub/net-worth-warp.ts.

// A step smaller than this (cents, $1) is not a "real" move.
export const REAL_STEP_CENTS = 100;

// When the scale changes at all (all must hold): the largest day's move in view is at least
// WARP_DOMINANCE_RATIO times the median real move; on the plain linear fit at least
// WARP_UNDER_FLOOR_SHARE of the real moves would draw under the floor (4 px, 3 on a phone); and
// there is a big gap (below). Otherwise the plain linear fit, exactly: when in doubt, linear. (25,
// not 8: ordinary days of $3 to $138 are 46 times apart at the extreme and must stay linear.)
export const WARP_DOMINANCE_RATIO = 25;
export const WARP_UNDER_FLOOR_SHARE = 1 / 3;
export const WARP_FLOOR_PX = 4;
export const WARP_FLOOR_PHONE_PX = 3;

// A big gap: a gap between neighbouring sorted values in view that is at least
// WARP_BIG_GAP_TIMES (the same 25 as the trigger) times the median real move in view; the largest
// WARP_BIG_GAPS_MAX at most. Two big moves of about the same size are both big.
export const WARP_BIG_GAP_TIMES = WARP_DOMINANCE_RATIO;
export const WARP_BIG_GAPS_MAX = 3;

// How much of the plot's height the big gaps together get: WARP_GAP_SHARE with one gap,
// WARP_GAP_SHARE_MANY with two or three (split in proportion to their dollars); more, up to
// WARP_GAP_SHARE_MAX, when a shortened gap would not be drawn taller than the tallest ordinary
// step (the big jump is always the tallest move).
export const WARP_GAP_SHARE = 0.4;
export const WARP_GAP_SHARE_MANY = 0.5;
export const WARP_GAP_SHARE_MAX = 0.6;
export const WARP_GAP_SHARE_STEP = 0.05;

// The least room between two axis labels, in pixels, and the most labels (a region of days with
// no label may get one more).
export const WARP_TICK_GAP_PX = 18;
export const WARP_TICKS_MAX = 5;

// The one sentence shown while the scale has a shortened gap.
export const WARP_NOTE = "Big jumps are drawn smaller here so small ones show.";
