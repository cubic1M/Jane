import { describe, expect, it } from "vitest";
import { collectorKind } from "@/config/detectors-debt";
import { NOT_COLLECTORS } from "./__fixtures__/collector-names";
import {
  AGENCIES,
  FILED_AS_A_CATCH_ALL,
  NAMED,
  SAYS_SOMETHING_ELSE,
  SHOPS_AND_HAULERS,
} from "./__fixtures__/collector-lines";

// Walker 12-01 on 20a850350 (#2492): a collection agency a bank files as general services lost its card.
// Matching fix 3: only a category that clearly says something else excludes. Each name is tried under each
// category a bank might send.

describe("a collection agency's card, under every category a bank might send", () => {
  for (const name of AGENCIES) {
    for (const pfc of FILED_AS_A_CATCH_ALL) {
      it(`${name} filed as ${pfc ?? "no category"} fires`, () => {
        expect(collectorKind(name, pfc)).toBe("words");
      });
    }
    for (const pfc of SAYS_SOMETHING_ELSE) {
      it(`${name} filed as ${pfc} is not read from its words`, () => {
        expect(collectorKind(name, pfc)).toBeNull();
      });
    }
  }
  for (const name of NAMED) {
    for (const pfc of [...FILED_AS_A_CATCH_ALL, ...SAYS_SOMETHING_ELSE]) {
      it(`${name} filed as ${pfc ?? "no category"}: a named agency, whatever the filing`, () => {
        expect(collectorKind(name, pfc)).toBe("named");
      });
    }
  }
  for (const name of SHOPS_AND_HAULERS) {
    for (const pfc of [...FILED_AS_A_CATCH_ALL, ...SAYS_SOMETHING_ELSE]) {
      it(`${name} filed as ${pfc ?? "no category"} is no collector`, () => {
        expect(collectorKind(name, pfc)).toBeNull();
      });
    }
  }
  it("the walker's earlier hauler and shop list stays silent under its own categories", () => {
    for (const [name, pfc] of NOT_COLLECTORS) expect(collectorKind(name, pfc), name).toBeNull();
  });
});
