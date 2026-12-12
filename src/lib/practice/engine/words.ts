import { dollars } from "../bill-math";
import type { Offer } from "../jane/offer";

// What the owner is told in a to-do line: only figures from the vendor's own offer.
export function offerToDo(vendor: string, offer: Offer): string {
  const bits = [`${dollars(offer.monthlyCents)} a month`];
  if (offer.months) bits.push(`for ${offer.months} months`);
  if (offer.contractMonths) bits.push(`with a new ${offer.contractMonths}-month contract`);
  return `${vendor} offered ${bits.join(" ")}. Approve or decline on this page.`;
}
