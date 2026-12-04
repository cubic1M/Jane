import { describe, expect, it } from "vitest";
import { JOIN_TICKET_MINUTES, joinTicket, validJoinTicket } from "./ticket";

const NOW = 1_800_000_000_000;
const LIFE = JOIN_TICKET_MINUTES * 60_000;

describe("the sign-up page's Google ticket", () => {
  const ticket = joinTicket(NOW, "secret")!;

  it("is good for a short while", () => {
    expect(validJoinTicket(ticket, NOW, "secret")).toBe(true);
    expect(validJoinTicket(ticket, NOW + LIFE - 1, "secret")).toBe(true);
    expect(validJoinTicket(ticket, NOW + LIFE, "secret")).toBe(false);
  });

  it("can't be made longer, shorter or signed by anyone else", () => {
    const [until, mac] = ticket.split(".") as [string, string];
    expect(validJoinTicket(`${Number(until) + 1}.${mac}`, NOW, "secret")).toBe(false);
    expect(validJoinTicket(ticket, NOW, "another")).toBe(false);
    expect(validJoinTicket(ticket, NOW - LIFE, "secret")).toBe(false);
    for (const junk of [undefined, "", "1", "x.y", `${until}.`]) {
      expect(validJoinTicket(junk, NOW, "secret")).toBe(false);
    }
  });

  it("is never made or accepted without a secret", () => {
    expect(joinTicket(NOW, "")).toBeNull();
    expect(validJoinTicket(ticket, NOW, "")).toBe(false);
  });
});
