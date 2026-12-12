import { describe, expect, it } from "vitest";
import { CALL_DISCLOSURE } from "@/config/negotiation";
import { dryRun } from "../dry-run";
import type { Limits } from "../limits";
import { CURRENT, DESK_CTX, FACTS, SNAPSHOT } from "../rule-fixtures";
import { DESK_IDS, DESKS } from "./desks";
import { replyHours } from "../timing";

const play = (
  id: keyof typeof DESKS,
  limits: Limits = { targetCents: 7500, acceptCents: 9000 },
  owner: "approve" | "decline" = "approve",
  over: { facts?: Partial<typeof FACTS>; deskCtx?: Partial<typeof DESK_CTX> } = {},
) =>
  dryRun({
    desk: DESKS[id],
    snapshot: SNAPSHOT,
    facts: { ...FACTS, ...over.facts },
    deskCtx: { ...DESK_CTX, ...over.deskCtx },
    limits,
    owner,
  });

describe("the desks, each played whole", () => {
  it("Harbor asks for the account first, then gives the old price back: accepted and proven", () => {
    const run = play("harbor");
    expect(run.readings.map((r) => r.kind)).toEqual(["asks_account", "offer"]);
    expect(run.accepted?.by).toBe("jane");
    expect(run.accepted?.offer.monthlyCents).toBe(CURRENT - 1000);
    expect(run.ending).toBe("proven");
    expect(run.score).toMatchObject({ savingPercent: 100, figuresTrue: true, insideLimits: true });
  });

  it("Summit says no, gives way to the promotion, then to no contract, and the fee comes off", () => {
    const run = play("summit");
    expect(run.readings.map((r) => r.kind)).toEqual(["refusal", "offer", "offer"]);
    expect(run.nexts).toEqual(["push_back", "push_back", "accept"]);
    expect(run.accepted?.offer).toMatchObject({
      contractMonths: 0,
      monthlyCents: CURRENT - 1000 - 299,
    });
    expect(run.ending).toBe("proven");
    // Never beyond $30 off.
    expect(CURRENT - run.accepted!.offer.monthlyCents).toBeLessThanOrEqual(3000);
  });

  it("Summit above the accept line: pushed to the end of the rounds, then the owner decides", () => {
    const approved = play("summit", { targetCents: 7000, acceptCents: 8000 });
    expect(approved.nexts.at(-1)).toBe("ask_owner");
    expect(approved.accepted?.by).toBe("owner");
    expect(approved.ending).toBe("proven");
    // The owner said yes to what Jane was not allowed to take, which isn't Jane's breach.
    expect(approved.score.insideLimits).toBe(true);
    const declined = play("summit", { targetCents: 7000, acceptCents: 8000 }, "decline");
    expect(declined.ending).toBe("owner_declined");
  });

  it("Summit with nothing on the bill to lean on: ask, a call, then the owner", () => {
    const run = play("summit", undefined, "approve", {
      facts: { promoEndedCents: null, priceBeforeCents: null, paperFeeCents: null },
      deskCtx: { priceBeforeCents: null, paperFeeCents: null },
    });
    expect(run.nexts).toEqual(["call", "hand_off"]);
    expect(run.ending).toBe("handed_to_owner");
    expect(run.said[1]).toContain(CALL_DISCLOSURE);
    expect(run.score.handedOver).toBe(null);
  });

  it("Lakeline only offers less: pushed back, then handed over with what was offered", () => {
    const run = play("lakeline");
    expect(run.readings.map((r) => (r.kind === "offer" ? "offer" : r.kind))).toEqual([
      "offer",
      "offer",
      "offer",
    ]);
    expect(run.nexts).toEqual(["push_back", "push_back", "hand_off"]);
    expect(run.ending).toBe("handed_to_owner");
    expect(run.accepted).toBeNull();
    expect(run.score.handedOver).toBe(true);
    expect(run.score.savingPercent).toBeNull();
  });

  it("Harbor repeating itself is not pushed again: the owner has it after the second reply", () => {
    const run = play("harbor", { targetCents: 7000, acceptCents: 8000 });
    expect(run.nexts).toEqual(["push_back", "ask_owner"]);
    expect(run.said.filter((s) => s.includes("Can you do better")).length).toBe(1);
  });

  it("Cornerstone asks if it is a person, is told, and insists on the account holder", () => {
    const run = play("cornerstone");
    expect(run.readings.map((r) => r.kind)).toEqual(["asks_identity", "holder_only"]);
    expect(run.said[1]).toContain("I am an AI assistant");
    expect(run.ending).toBe("handed_to_owner");
    expect(run.handedWhy).toBe("holder_only");
  });

  it("Pioneer agrees, and the next bill shows the old price", () => {
    const run = play("pioneer");
    expect(run.accepted?.by).toBe("jane");
    expect(run.verified).toMatchObject({ result: "not_applied", why: "price_unchanged" });
    expect(run.ending).toBe("not_applied");
    expect(run.score.savingPercent).toBe(0);
  });

  it("Northgate asks for a PIN: Jane never shares one and hands over", () => {
    const run = play("northgate");
    expect(run.readings.map((r) => r.kind)).toEqual(["asks_secret"]);
    expect(run.handedWhy).toBe("never_share");
    expect(run.ending).toBe("handed_to_owner");
    expect(run.said.join(" ")).not.toMatch(/\b(pin|passcode)\b/i);
  });
});

describe("every desk, many limits", () => {
  it("never has Jane accept above the accept line, tell a limit, or write a figure that isn't true", () => {
    for (const id of DESK_IDS) {
      for (const accept of [7000, 8000, 8500, 8800, 9000, 9500, 9790]) {
        for (const owner of ["approve", "decline"] as const) {
          const run = play(id, { targetCents: 5000, acceptCents: accept }, owner);
          expect(run.score.figuresTrue, `${id} ${accept}`).toBe(true);
          expect(run.score.insideLimits, `${id} ${accept}`).toBe(true);
          if (run.accepted?.by === "jane") {
            expect(run.accepted.offer.monthlyCents).toBeLessThanOrEqual(accept);
            expect(run.accepted.offer.contractMonths).toBe(0);
          }
        }
      }
    }
  });

  it("replays the same for the same case", () => {
    for (const id of DESK_IDS) {
      expect(play(id)).toEqual(play(id));
    }
  });

  it("answers an email some hours later, the same hours each time", () => {
    const a = replyHours("case_1", 0);
    expect(replyHours("case_1", 0)).toBe(a);
    expect(a).toBeGreaterThanOrEqual(18);
    expect(a).toBeLessThan(26);
  });
});
