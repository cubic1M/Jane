import { BadRequest } from "../types";
import type { AprTier } from "./api";

// Alpaca's FDIC Bank Sweep Program (FDIC Sweep Program, List APR Tiers and Update an Account, read
// 2026-12-18), for the test account only, which is always an individual taxable account: Jane's
// opening sends no account type, so Alpaca opens its default (a trading account), never an IRA.
// Jane reads the tiers by name, never their rates, and enrolls with an explicit tier, never leaving
// it to Alpaca's default. With no tier the enrollment stays simulated and nothing is sent.
//
// Every FDIC, insurance, sweep or rate sentence a person could see waits for Cameron and counsel:
// none is written here, no rate is read or shown, and the program is only ever named this.
export const SWEEP_NAME = "Alpaca's FDIC Bank Sweep";

// Which tier to enroll in: the only one, or the one marked default (sent by name); null when there
// are none. Several and no single default: which one is the founders' call with Alpaca.
export function tierFor(tiers: readonly AprTier[]): string | null {
  if (tiers.length === 0) return null;
  if (tiers.length === 1) return tiers[0]!.name;
  const defaults = tiers.filter((tier) => tier.isDefault);
  if (defaults.length === 1) return defaults[0]!.name;
  throw new BadRequest("which of Alpaca's tiers is the founders' call");
}
