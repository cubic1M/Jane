// The one-page sign-up for Jane's texting loop (/join): an email, a phone number, two boxes and the
// bank link. Texting itself isn't built; this only collects the number and the consents.
//
// While the page is on, it is also the one way to an account without an invite
// (src/lib/invites.ts holdJoinPlace). Turning it on in production opens sign-up to anyone.

export const JOIN_PATH = "/join";

// Off for real people until a lawyer has read the wording below. "local" is a dev server, tests,
// or a production build serving this machine (the end-to-end run), and never anything Vercel runs:
// anything else is production, where the page, its route and its actions answer 404.
export const JOIN_PAGE = { production: false, local: true } as const;

const THIS_MACHINE = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/;

function servesThisMachine(address: string | undefined): boolean {
  return Boolean(address && URL.canParse(address) && THIS_MACHINE.test(new URL(address).hostname));
}

// Unsure counts as production: a production build with no AUTH_URL is off. So is any Vercel
// deployment, whatever its address says (one copied from a developer's .env would say localhost).
export function joinPageOn(env: Record<string, string | undefined> = process.env): boolean {
  const deployed = Boolean(env.VERCEL || env.VERCEL_ENV);
  const local = !deployed && (env.NODE_ENV !== "production" || servesThisMachine(env.AUTH_URL));
  return JOIN_PAGE[local ? "local" : "production"];
}

// DRAFT WORDING, not yet read by a lawyer. A lawyer's edits are made here and nowhere else: change
// the words and the version together. Each consent is stored with the words shown and the version,
// and someone who agreed to earlier words is asked again.
export const JOIN_CONSENT_VERSION = "draft-2026-12-03.2";

export const JOIN_BOXES = {
  contact:
    "I give Jane permission to contact companies for me by email, letter or phone about my bills, fees and subscriptions, and only after I say yes to each one. To check what it finds, Jane's two founders may see my transactions.",
  texts:
    "I agree to get text messages from Jane at this number about my accounts and the things I ask it to do. Message frequency varies. Message and data rates may apply. Reply STOP to end, HELP for help.",
} as const;

export type JoinBox = keyof typeof JOIN_BOXES;

// Shown under the boxes (DRAFT too). Saving the two consents records the Terms and Privacy Policy
// as accepted, the same record /terms/accept makes. "Terms" and "Privacy Policy" become the links.
export const JOIN_TERMS_LINE =
  "By ticking both boxes you also agree to the Terms and Privacy Policy.";
