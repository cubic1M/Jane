// Explicit lists for src/traps/fee-narrowing.test.ts: every line whose reading changed from the live
// pattern (192ff5a), with the reason.
export const LOST: Record<string, Record<string, string>> = {
  "no category": {
    "MEMBERSHIP FEE CREDIT":
      "names membership: it cancels only a fee whose own text says membership (an annual membership fee), not any fee",
    "MEMBERSHIP FEE REFUND":
      "names membership: it cancels only a fee whose own text says membership (an annual membership fee), not any fee",
    "CONSULTING FEE ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ZELLE FROM J SMITH TUTORING FEE CREDIT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ACH CREDIT FINDERS FEE ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "SPEAKING FEE ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "TUITION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "STANFORD TUITION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "REGISTRATION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "APPLICATION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "ENROLLMENT FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "GYM MEMBERSHIP FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "PLANET FITNESS ANNUAL MEMBERSHIP FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "DELIVERY FEE REFUND DOORDASH":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "TICKET FEE REFUND TICKETMASTER":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "UNIVERSITY CLUB DUES FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "SCHOOL LUNCH FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "COLLEGE APPLICATION FEE CREDIT":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "STRIPE PROCESSING FEE REFUND": "a payment processor's refund, not the bank's",
    "PAYPAL FEE REFUND": "a payment processor's refund, not the bank's",
    "SQUARE FEE ADJUSTMENT": "a payment processor's refund, not the bank's",
    "FEE REFUND FOR TUITION":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "TUITION OVERDRAFT FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "INTEREST FEE CREDIT":
      "an interest or finance charge given back cancels no bank fee (f305334 item 2, kept)",
    "SHIPPING FEE REFUND":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "RESTOCKING FEE CREDIT":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "CHANGE FEE REFUND AIRLINE":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "DOCTOR VISIT FEE REFUND":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "PROCESSING FEE REFUND AMAZON":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
  },
  "other bank fees": {
    "SALARY CREDIT FEE BONUS":
      "a name in front of its fee words (salary): money from a payer, not the bank's own fee given back (matching fix 4)",
    "MEMBERSHIP FEE CREDIT":
      "names membership: it cancels only a fee whose own text says membership (an annual membership fee), not any fee",
    "MEMBERSHIP FEE REFUND":
      "names membership: it cancels only a fee whose own text says membership (an annual membership fee), not any fee",
    "ACH CREDIT SMITH CO CONSULTING FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "WIRE CREDIT SPEAKING FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ACH CREDIT DIRECTOR FEES":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "MOBILE DEPOSIT CREDIT TUTORING FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "CONSULTING FEE ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ACH CREDIT ACME SERVICE FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "WIRE CREDIT LEGAL FEE REIMBURSEMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ACH CREDIT ARTIST BOOKING FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "DIRECT DEPOSIT CREDIT PIANO LESSON FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ZELLE FROM J SMITH TUTORING FEE CREDIT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "REMOTE DEPOSIT CREDIT HONORARIUM FEE":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ACH CREDIT FINDERS FEE ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "WIRE CREDIT CONSULTING FEES":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "ACH CREDIT PAYROLL ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "SPEAKING FEE ADJUSTMENT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "BOARD FEES CREDIT":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "TUITION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "STANFORD TUITION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "REGISTRATION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "APPLICATION FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "BOOKING FEE REFUNDED":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "ENROLLMENT FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "GYM MEMBERSHIP FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "PLANET FITNESS ANNUAL MEMBERSHIP FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "DELIVERY FEE REFUND DOORDASH":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "TICKET FEE REFUND TICKETMASTER":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "UNIVERSITY CLUB DUES FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "SCHOOL LUNCH FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "COLLEGE APPLICATION FEE CREDIT":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "STRIPE PROCESSING FEE REFUND": "a payment processor's refund, not the bank's",
    "PAYPAL FEE REFUND": "a payment processor's refund, not the bank's",
    "SQUARE FEE ADJUSTMENT": "a payment processor's refund, not the bank's",
    "FEE REFUND FOR TUITION":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "TUITION OVERDRAFT FEE REFUND":
      "a refund of a school's, shop's, booking's, gym's or club's fee, not a bank fee (walker 12-01, kept)",
    "INTEREST CHARGE REVERSAL":
      "an interest or finance charge given back cancels no bank fee (f305334 item 2, kept)",
    "FINANCE CHARGE ADJUSTMENT":
      "an interest or finance charge given back cancels no bank fee (f305334 item 2, kept)",
    "INTEREST FEE CREDIT":
      "an interest or finance charge given back cancels no bank fee (f305334 item 2, kept)",
    "MEMBERSHIP REFUND":
      "names membership: it cancels only a fee whose own text says membership (an annual membership fee), not any fee",
    "SHIPPING FEE REFUND":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "RESTOCKING FEE CREDIT":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "CHANGE FEE REFUND AIRLINE":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "DOCTOR VISIT FEE REFUND":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "PROCESSING FEE REFUND AMAZON":
      "another party's fee (a shop, airline, doctor): the fee noun follows a word that is no bank fee kind",
    "LEGAL FEES REFUND":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "DIRECT DEPOSIT ACME PAYROLL":
      "income or another payer's fee worded like a refund; no bank fee kind in front of its fee noun (20a850350 item 2a)",
    "INTEREST PAYMENT":
      "an interest or finance charge given back cancels no bank fee (f305334 item 2, kept)",
  },
};
export const GAINED: Record<string, Record<string, string>> = {
  "no category": {
    "SERVICE CHARGE REFUND":
      "a bank-fee wording the live pattern missed and the walker named (f305334 items 1, #2486), kept",
    "MONTHLY MAINTENANCE FEE WAIVER":
      "a bank-fee wording the live pattern missed and the walker named (f305334 items 1, #2486), kept",
    "CREDIT FOR SERVICE CHARGE":
      "a bank-fee wording the live pattern missed and the walker named (f305334 items 1, #2486), kept",
  },
  "other bank fees": {},
};
