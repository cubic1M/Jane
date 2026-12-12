// The permission letter (src/lib/letters, behind BUSINESS=1): what a business signs so that Jane may
// speak to its phone or internet vendor about one account. Nothing here is wired into the engine yet:
// real business cases do not exist, and no vendor is contacted.

// The version of the letter's words (src/lib/letters/template.ts). A change to the words is a new
// version; a signed letter keeps the version it was signed under.
export const LETTER_VERSION = "1";

// How long a signed letter counts, the signing day being day 1.
export const LETTER_DAYS = 90;

// The one version of the words a lawyer has read; null while none has. checkLetter never says a letter
// is good for a real vendor unless the letter was signed under exactly this version. Pinned by a test
// (src/lib/letters/blocks.test.ts), the way REAL_ACCOUNT_ADVICE is: a boolean would bless every later
// edit of the words, and every older letter.
export const LETTER_REVIEWED_VERSION: string | null = null;

// Jane's own details, printed in the letter when set and kept as signed. All empty today: no company is
// registered. While the legal name is empty, checkLetter says no_legal_name. Pinned by the same test.
export const JANE_DETAILS: { legalName: string; address: string; phone: string; email: string } = {
  legalName: "",
  address: "",
  phone: "",
  email: "",
};

// The longest each typed field may be (characters), so a letter is a page and a form is not a place to
// put a book.
export const LETTER_FIELD_MAX = {
  name: 120,
  title: 80,
  address: 240,
  phone: 30,
  email: 120,
  account: 40,
} as const;

// The honest note on the form and on the signed letter's page: outside the letter's own text.
export const VENDOR_CODE_NOTE =
  "Some vendors only speak to a contact listed on the account, or ask for the account's security code. Jane never asks you for that code. When a vendor asks, Jane hands that step back to you.";

// On the signed letter's page.
export const KEPT_NOTE =
  "The signed letter is kept as a record until you delete your account. Printing it is your copy.";

// On every page of the letters while a block holds (checkLetter, src/lib/letters/check.ts).
export const NOT_CONTACTING_NOTE = "Jane does not contact real vendors yet.";
