// The landing page's terminal look (src/app/page.tsx, landing.css), which the founder asked for on
// this page (12-03): the same colours, square dashed edges and bracketed buttons.

export const BUTTON =
  "inline-flex h-12 w-full items-center justify-center bg-[var(--landing-hi)] px-8 text-base font-semibold text-[var(--landing-bg)] transition-colors hover:bg-[var(--landing-mid)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--landing-hi)] disabled:cursor-not-allowed disabled:opacity-40";

export const SECOND_BUTTON =
  "inline-flex h-12 w-full items-center justify-center border border-[var(--landing-dot)] px-8 text-base font-semibold text-[var(--landing-hi)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--landing-hi)]";

export const FIELD =
  "h-12 border border-[var(--landing-dot)] bg-transparent px-4 text-base text-[var(--landing-hi)] focus-visible:outline-2 focus-visible:outline-[var(--landing-hi)]";

// What's wrong with a field, said under it.
export const FIELD_ERROR = "text-sm font-semibold text-[var(--landing-hi)]";

export const LINK =
  "font-medium text-[var(--landing-hi)] underline underline-offset-2 hover:no-underline";

export const QUIET = "text-sm text-[var(--landing-dot)]";
