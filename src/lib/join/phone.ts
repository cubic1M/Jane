// A US phone number as typed, to E.164 (+1XXXXXXXXXX), or null if it isn't one. Safe in the browser.

const AS_TYPED = /^\+?[\d\s().-]+$/;
// Area code and exchange both start 2-9; an area code like 911 is a service, not a place.
const TEN_DIGITS = /^(?![2-9]11)[2-9]\d{2}[2-9]\d{6}$/;

export function normalizeUsPhone(typed: string): string | null {
  const text = typed.trim();
  if (text.length > 30 || !AS_TYPED.test(text)) return null;
  let digits = text.replace(/\D/g, "");
  // With a "+" the country code must be there, and be 1.
  if (text.startsWith("+") && !(digits.length === 11 && digits.startsWith("1"))) return null;
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return TEN_DIGITS.test(digits) ? `+1${digits}` : null;
}

// A stored number (+1XXXXXXXXXX) as it's written: (650) 555-0123.
export function showUsPhone(stored: string): string {
  return stored.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
}
