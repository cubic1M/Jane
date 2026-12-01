// Names that carry the word collection and are not debt collectors, each with the category the bank
// sends for them (walker, 12-01). Used by the debt traps and the widening check.
// What the bank sends for a hauler or a shop: the lines Jane files as utilities or shopping.
export const WASTE = "RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT";
const SHOP = "GENERAL_MERCHANDISE_OTHER_GENERAL_MERCHANDISE";
const TOLL = "TRANSPORTATION_TOLLS";
export const NOT_COLLECTORS: readonly (readonly [string, string])[] = [
  ["ACE TRASH COLLECTION INC", WASTE],
  ["GARBAGE COLLECTION CO", WASTE],
  ["REFUSE COLLECTION LLC", WASTE],
  ["SOLID WASTE COLLECTION SYSTEMS", WASTE],
  ["WASTE COLLECTION SERVICE", WASTE],
  ["THE SHOE COLLECTION INC", SHOP],
  ["RUG COLLECTION LLC", SHOP],
  ["CAR COLLECTION GROUP", SHOP],
  ["TOLL COLLECTION SVCS", TOLL],
  ["FRICK COLLECTION MEMBERSHIP", "ENTERTAINMENT_MUSEUMS_AND_GALLERIES"],
];
