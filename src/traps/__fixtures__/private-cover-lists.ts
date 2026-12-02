// Explicit lists for src/traps/private-cover-narrowing.test.ts, each with its reason.
export const COVER_LOST: Record<string, string> = {
  "AETNA PHARMACY | GENERAL_SERVICES_INSURANCE":
    "a care place (pharmacy, dental, vision, urgent care), not a premium (walker 12-01, 20a850350 item 1)",
  "AETNA DENTAL GROUP | GENERAL_SERVICES_INSURANCE":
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

// The lines this PR (matching fix 4) adds beside the live reading at 192ff5a, each with its reason.
const DV =
  "a dental or vision plan's premium: an insurer's name or plan words with no place word (walker 12-02)";
for (const k of [
  "KAISER PERMANENTE DENTAL | GENERAL_SERVICES_INSURANCE",
  "KAISER PERMANENTE VISION | GENERAL_SERVICES_INSURANCE",
  "DELTA DENTAL | GENERAL_SERVICES_INSURANCE",
  "DELTA DENTAL INSURANCE | GENERAL_SERVICES_INSURANCE",
  "DELTA DENTAL OF CALIFORNIA | none",
  "CIGNA VISION | GENERAL_SERVICES_INSURANCE",
  "CIGNA DENTAL | none",
  "VSP | GENERAL_SERVICES_INSURANCE",
  "VSP | MEDICAL_EYE_CARE",
  "VSP VISION CARE | GENERAL_SERVICES_INSURANCE",
  "VSP VISION CARE | MEDICAL_EYE_CARE",
  "GUARDIAN DENTAL | MEDICAL_DENTAL_CARE",
  "GUARDIAN DENTAL | none",
  "EYEMED VISION CARE | GENERAL_SERVICES_INSURANCE",
  "DAVIS VISION | GENERAL_SERVICES_INSURANCE",
  "DENTEGRA | GENERAL_SERVICES_INSURANCE",
  "ACME DENTAL INSURANCE | none",
  "ACME DENTAL PLAN PREMIUM | GENERAL_SERVICES_INSURANCE",
  "ACME VISION BENEFITS | GENERAL_SERVICES_INSURANCE",
  "ACME VISION COVERAGE | none",
  "AETNA VISION | none",
  "HUMANA DENTAL | GENERAL_SERVICES_INSURANCE",
])
  COVER_GAINED[k] = DV;

// Cover for a car, a home or a pet at a life or health insurer's name (matching fix 4, walker 12-02).
const NOT_A_PERSON =
  "cover for a car, a home or a pet, not for a person: read first, whatever the insurer's name (walker 12-02)";
for (const k of [
  "METLIFE AUTO | GENERAL_SERVICES_INSURANCE",
  "METLIFE AUTO | none",
  "METLIFE HOME | GENERAL_SERVICES_INSURANCE",
  "METLIFE HOME | none",
  "METLIFE AUTO & HOME | GENERAL_SERVICES_INSURANCE",
  "METLIFE HOMEOWNERS | GENERAL_SERVICES_INSURANCE",
  "METLIFE RENTERS INSURANCE | GENERAL_SERVICES_INSURANCE",
  "METLIFE AUTO INSURANCE | GENERAL_SERVICES_INSURANCE",
  "PETFIRST HEALTHCARE | GENERAL_SERVICES_INSURANCE",
  "PETFIRST HEALTHCARE | none",
  "ASPCA HEALTHCARE PLAN | GENERAL_SERVICES_INSURANCE",
  "PET HEALTHCARE PLAN | GENERAL_SERVICES_INSURANCE",
])
  COVER_LOST[k] = NOT_A_PERSON;
