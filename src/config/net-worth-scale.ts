// The net worth line's vertical scale when a big move would flatten the small ones (founder, Nov
// 28: "9 dollar spending and 138 looks the same because compared to networth it's only like a flat
// line"). The maths is src/components/hub/net-worth-warp.ts.

// Every real step in view is drawn at least this tall (pixels) while there is room: 4, and 3 on
// a phone.
export const WARP_FLOOR_PX = 4;
export const WARP_FLOOR_PHONE_PX = 3;

// A step smaller than this (cents, $1) is not a "real" move: it gets no floor.
export const REAL_STEP_CENTS = 100;

// The power the steps' sizes are raised to, as little compression as needed: 1 is the plain linear
// fit, never below WARP_EXPONENT_MIN (the Changes view's old scale used the same).
export const WARP_EXPONENT_MIN = 0.45;
export const WARP_EXPONENT_STEP = 0.01;

// When the scale changes at all: only when one step dominates. Both must hold: the largest day's
// move in view is at least WARP_DOMINANCE_RATIO times the median real move, and on the plain
// linear fit at least WARP_UNDER_FLOOR_SHARE of the real moves would draw under the floor.
// Otherwise the plain linear fit, exactly: when in doubt, linear. (25, not 8: ordinary days of $3
// to $138 are 46 times apart at the extreme and must stay linear; an $8,000 day is hundreds of
// times the median.)
export const WARP_DOMINANCE_RATIO = 25;
export const WARP_UNDER_FLOOR_SHARE = 1 / 3;

// The least room between two axis labels, in pixels, and the most labels.
export const WARP_TICK_GAP_PX = 18;
export const WARP_TICKS_MAX = 5;

// The one sentence shown while the scale is compressed.
export const WARP_NOTE = "Big jumps are drawn smaller here so small ones show.";
