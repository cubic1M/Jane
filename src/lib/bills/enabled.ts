import { notFound } from "next/navigation";

// The bill check is off unless BUSINESS=1 (set in the environment, never in code). Every page, route
// and action under /business answers 404 when it is off, so nothing about it can be found.
export const businessEnabled = (): boolean => process.env.BUSINESS === "1";

// For a page or an action: not there at all when the check is off.
export function requireBusiness(): void {
  if (!businessEnabled()) notFound();
}
