import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const models = [...schema.matchAll(/^model (Business\w*) \{([\s\S]*?)^\}/gm)].map(
  ([, name, body]) => ({ name, body }),
);

describe("the bill check's tables", () => {
  it("are the seven the design lists, each with a user_id and its own table name", () => {
    expect(models.map((m) => m.name).sort()).toEqual([
      "Business",
      "BusinessBill",
      "BusinessBillFile",
      "BusinessBillFinding",
      "BusinessBillLine",
      "BusinessBillNote",
      "BusinessBillService",
    ]);
    for (const { name, body } of models) {
      expect(body, name).toMatch(/^\s+userId\s+String\s+@map\("user_id"\)/m);
      expect(body, name).toMatch(/@@map\("business(es|_bills?|_bill_\w+)"\)/);
    }
  });

  it("keep the encrypted file out of every table a list or a report reads", () => {
    for (const { name, body } of models) {
      const hasBytes = /\bBytes\b/.test(body);
      expect(hasBytes, `${name} holds bytes`).toBe(name === "BusinessBillFile");
    }
  });

  it("delete a bill's rows with the bill, and everything with the person", () => {
    for (const { name, body } of models) {
      expect(body, name).toMatch(/user\s+User\s+@relation\([^)]*onDelete: Cascade/);
      if (name !== "Business" && name !== "BusinessBill") {
        expect(body, name).toMatch(/bill\s+BusinessBill\s+@relation\([^)]*onDelete: Cascade/);
      }
    }
  });

  it("keep money as whole cents", () => {
    for (const { name, body } of models) {
      expect(body, name).not.toMatch(/\b(Float|Decimal)\b/);
    }
  });
});
