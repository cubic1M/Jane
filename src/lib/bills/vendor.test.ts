import { describe, expect, it } from "vitest";
import { VENDORS } from "@/config/bills";
import { resolveVendor } from "./vendor";

describe("resolveVendor", () => {
  it.each([
    ["Comcast Business", "comcast_business"],
    ["COMCAST BUSINESS, LLC", "comcast_business"],
    ["AT&T Mobility LLC", "att_business"],
    ["AT&T", "att_business"],
    ["AT&T Corp.", "att_business"],
    ["Verizon Wireless", "verizon_business"],
    ["Spectrum Business", "spectrum_business"],
    ["Charter Communications", "spectrum_business"],
    ["Cox Communications", "cox_business"],
    ["T-Mobile USA, Inc.", "tmobile_business"],
    ["Frontier Communications", "frontier_business"],
    ["CenturyLink", "lumen_business"],
    ["Lumen Technologies", "lumen_business"],
    ["RingCentral, Inc.", "ringcentral"],
    ["Nextiva", "nextiva"],
    ["8x8, Inc.", "8x8"],
  ])("%s is %s", (name, key) => {
    expect(resolveVendor(name)?.key).toBe(key);
  });

  it.each(["", "   ", "Northline Business Internet", "Coxswain Marine Supply", "Attic Storage Co"])(
    "knows no vendor in %j",
    (name) => {
      expect(resolveVendor(name)).toBeNull();
    },
  );

  it("has an unambiguous alias list", () => {
    const seen = new Map<string, string>();
    for (const vendor of VENDORS) {
      for (const alias of vendor.aliases) {
        expect(seen.get(alias), `${alias} is on two vendors`).toBeUndefined();
        seen.set(alias, vendor.key);
        expect(alias).toMatch(/^[a-z0-9]+$/);
      }
    }
  });
});
