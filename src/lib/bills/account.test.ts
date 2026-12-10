import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { accountHash, normalizeAccount } from "./account";

describe("normalizeAccount", () => {
  it.each([
    ["3590604", "3590604", "0604"],
    ["265725882-00001", "26572588200001", "0001"],
    ["8812 4470 0931", "881244700931", "0931"],
    ["1-4472-8830-1902", "1447288301902", "1902"],
    ["ab-12 34", "AB1234", "1234"],
  ])("%s", (raw, normalized, last4) => {
    expect(normalizeAccount(raw)).toEqual({ normalized, last4 });
  });

  it.each(["", "123", "12-3", "1234567890123456789012345", "12#34", "12\n34x?"])(
    "refuses %j",
    (raw) => {
      expect(normalizeAccount(raw)).toBeNull();
    },
  );
});

describe("accountHash", () => {
  const key = (id: string, byte: number) => ({ id, key: Buffer.alloc(32, byte) });

  it("is versioned, names its key and never holds the number", () => {
    const hash = accountHash("26572588200001", "verizon_business", key("legacy", 1));
    expect(hash).toMatch(/^h1:legacy:[0-9a-f]{64}$/);
    expect(hash).not.toContain("26572588200001");
  });

  it("is the same for the same number and key, and different otherwise", () => {
    const a = accountHash("3590604", "nextiva", key("legacy", 1));
    expect(accountHash("3590604", "nextiva", key("legacy", 1))).toBe(a);
    expect(accountHash("3590605", "nextiva", key("legacy", 1))).not.toBe(a);
  });

  it("changes with the key, and says which key, so a rotation can be seen", () => {
    const old = accountHash("3590604", "nextiva", key("legacy", 1));
    const rotated = accountHash("3590604", "nextiva", key("k2", 2));
    expect(rotated).not.toBe(old);
    expect(rotated.split(":")[1]).toBe("k2");
    expect(old.split(":")[1]).toBe("legacy");
  });

  it("is not the plain keyed hash of the number: the key is derived with a fixed label", () => {
    const plain = accountHash("3590604", "nextiva", key("legacy", 1)).split(":")[2];
    const direct = createHmac("sha256", Buffer.alloc(32, 1))
      .update("nextiva:3590604")
      .digest("hex");
    expect(plain).not.toBe(direct);
  });
});
