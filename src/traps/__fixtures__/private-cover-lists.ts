// Explicit lists for src/traps/private-cover-narrowing.test.ts, each with its reason.
export const COVER_LOST: Record<string, string> = {
  "AETNA PHARMACY | GENERAL_SERVICES_INSURANCE":
    "a care place (pharmacy, dental, vision, urgent care), not a premium (walker 12-01, 20a850350 item 1)",
  "AETNA DENTAL GROUP | GENERAL_SERVICES_INSURANCE":
    "a care place (pharmacy, dental, vision, urgent care), not a premium (walker 12-01, 20a850350 item 1)",
  "UNITED HEALTHCARE VISION | GENERAL_SERVICES_INSURANCE":
    "a care place (pharmacy, dental, vision, urgent care), not a premium (walker 12-01, 20a850350 item 1)",
  "BLUE CROSS URGENT CARE | GENERAL_SERVICES_INSURANCE":
    "a care place (pharmacy, dental, vision, urgent care), not a premium (walker 12-01, 20a850350 item 1)",
  "METLIFE STADIUM PARKING | none":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "METLIFE STADIUM PARKING | GENERAL_SERVICES_INSURANCE":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "METLIFE STADIUM | GENERAL_SERVICES_INSURANCE":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "MET LIFE STADIUM | none":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "METLIFE-STADIUM PARKING | GENERAL_SERVICES_INSURANCE":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "AETNA PARK STADIUM TICKETS | GENERAL_SERVICES_INSURANCE":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "SUN LIFE STADIUM | GENERAL_SERVICES_INSURANCE":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "NEW YORK LIFE ARENA | GENERAL_SERVICES_INSURANCE":
    "a venue or car park named after an insurer; LIFE inside METLIFE is no cover (walker 12-01)",
  "LIFE TIME FITNESS | none": "a gym or store that shares the word life, not cover (walker 12-01)",
  "LIFE TIME FITNESS | GENERAL_SERVICES_INSURANCE":
    "a gym or store that shares the word life, not cover (walker 12-01)",
  "LIFE STORAGE | GENERAL_SERVICES_INSURANCE":
    "a gym or store that shares the word life, not cover (walker 12-01)",
  "LIFE INSPIRED FITNESS | GENERAL_SERVICES_INSURANCE":
    "a gym or store that shares the word life, not cover (walker 12-01)",
  "PACIFIC LIFE FITNESS | GENERAL_SERVICES_INSURANCE":
    "a gym or store that shares the word life, not cover (walker 12-01)",
};
export const COVER_GAINED: Record<string, string> = {
  "NORTHWESTERN MUTUAL | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "KAISER PERMANENTE | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "KAISER PERMANENTE | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "KAISER FOUNDATION HEALTH PLAN | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "KAISER FOUNDATION HEALTH PLAN | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "KAISER HEALTH PLAN PREMIUM | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "UHC INSURANCE | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "AETNA | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "CIGNA | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "CIGNA HEALTH PREMIUM | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "HUMANA | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "HUMANA INS PREMIUM | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "ANTHEM BLUE CROSS | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "BLUE CROSS PREMIUM | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "BLUE SHIELD OF CALIFORNIA | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "BCBS PREMIUM | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "LINCOLN FINANCIAL | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "LINCOLN FINANCIAL GROUP | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "PRUDENTIAL FINANCIAL | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "PRUDENTIAL INS CO PREMIUM | GENERAL_SERVICES_INSURANCE":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "MASSMUTUAL | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "TRANSAMERICA | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "ACME HEALTH CARE INSURANCE | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "HEALTH PLAN PMT | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
  "OSCAR HEALTH | none":
    "a named life or health insurer the live reading missed (walker 12-01 'must still fire', #2482)",
};
