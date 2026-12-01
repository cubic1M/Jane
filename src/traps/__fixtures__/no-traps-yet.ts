// Gate 1 (findings gates): the suggestion detectors a real beta person can get that do not yet have
// two people they fire for and three they stay silent for (src/traps/__fixtures__/detector-traps.ts). Most of
// them read facts no sample person has told Jane (a loan, a policy, a tax form), so they need
// made-up people built for them. This is a debt list and only shrinks: src/traps/traps.test.ts
// fails when a detector is on it that has traps now (take it off), when a detector without traps is
// not on it, and when it grows past NO_TRAPS_YET_MAX. A new detector arrives with its traps; it does
// not join this list.
export const NO_TRAPS_YET: readonly string[] = [
  "books:data_problems",
  "close:month_close",
  "cost:clipper_start",
  "cost:fee_waiver_met",
  "cost:lifeline",
  "cost:low_cost_internet",
  "cost:student_checking",
  "cost:transit_pass",
  "cost:utility_discount",
  // Its page, /loans/family, is hidden in the beta (src/config/hidden-pages.ts), so no real person gets
  // the card and nobody can fire it: it comes off when the page does or the card goes.
  "debt:family_loans",
  "figures:figure_check",
  "insurance:auto_insurance",
  "insurance:card_cover",
  "insurance:cardinal_care_check",
  "insurance:cover_change",
  "insurance:deductible_met",
  "insurance:device_cover_twice",
  "insurance:employer_benefits",
  "insurance:fsa_deadline",
  "insurance:insurance_claim",
  "insurance:insurance_negotiation",
  "insurance:medical_bill_dispute",
  "insurance:policy_documents",
  "investing:company_stock_share",
  "investing:costly_products",
  "investing:rollover_clock",
  "life_event:household_setup",
  "life_event:life_checklist",
  "life_event:pay_stopped",
  "safe_to_spend:aid_priority_date",
  "safe_to_spend:bill_gap_ahead",
  // Its page, /loans/tight, is hidden in the beta, so no real person gets the card: its people are
  // tried at the detector (src/traps/hidden-page-traps.test.ts) and it comes off when the page returns.
  "safe_to_spend:low_balance",
  "safe_to_spend:stanford_bill_due",
  "steady_pay:income_smoothing",
  "subscriptions:free_through_school",
  "subscriptions:student_discounts",
  "taxes:ca_renters_credit",
  "taxes:disaster_relief",
  "taxes:draft_return_check",
  "taxes:earned_income_credit",
  "taxes:education_credit",
  "taxes:eftps_move",
  "taxes:file_return",
  "taxes:filing_extension",
  "taxes:hsa_over_limit",
  "taxes:identity_ip_pin",
  "taxes:inherited_ira",
  "taxes:medical_deduction",
  "taxes:ptc_repayment",
  "taxes:refund_withholding",
  "taxes:savers_credit",
  "taxes:savers_match",
  "taxes:side_income_tax",
  "taxes:social_security_taxed",
  "taxes:state_move",
  "taxes:stipend_tax",
  "taxes:stock_vest_tax",
  "taxes:student_tax_residency",
  "taxes:tax_forms_coming",
  "taxes:tax_not_yet_paid",
  "taxes:unemployment_tax",
  "taxes:vehicle_deduction",
  "taxes:withholding_part_year",
  "taxes:withholding_two_jobs",
  "tradeoffs:goal_tradeoffs",
  "two:bill_split",
];

// Never raise this. Lower it as detectors get their traps.
export const NO_TRAPS_YET_MAX = 66;
