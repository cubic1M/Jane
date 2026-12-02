// Dates in the chat read the way the pages write them ("Dec 1, 2025"), never as 2025-12-01. The
// tools keep the ISO day for code (the figure ledger reads it); what Claude is sent and what the
// person is shown are in the page's words. Pure string work: a day is never moved by a time zone.

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

// A whole YYYY-MM-DD (not inside a longer number or id), then a YYYY-MM month on its own.
const ISO_DAY = /(?<![\w-])((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?![\w-])/g;
const ISO_MONTH = /(?<![\w-])((?:19|20)\d{2})-(0[1-9]|1[0-2])(?![\w-]|\d)/g;

export const hasIsoDate = (text: string): boolean => {
  ISO_DAY.lastIndex = 0;
  ISO_MONTH.lastIndex = 0;
  return ISO_DAY.test(text) || ISO_MONTH.test(text);
};

// "2025-12-01" as "Dec 1, 2025".
export function pageDate(year: string, month: string, day: string): string {
  return `${MONTH_ABBR[Number(month) - 1]} ${Number(day)}, ${year}`;
}

// Every ISO day or month in text, written as the pages write it. Run on what Claude is sent and on
// what the person is shown, so a date that slipped through still never reads as year-month-day.
export function pageDates(text: string): string {
  return text
    .replace(ISO_DAY, (_all, y: string, m: string, d: string) => pageDate(y, m, d))
    .replace(ISO_MONTH, (_all, y: string, m: string) => `${MONTH_ABBR[Number(m) - 1]} ${y}`);
}
