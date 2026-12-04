import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here: React's hooks are replaced and the component function called directly, so what the
// button asks for, and in what order, can be driven by hand.
const { states } = vi.hoisted(() => ({
  states: { values: [] as unknown[], at: 0, ready: true },
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = states.at++;
    if (index >= states.values.length) states.values.push(initial);
    return [states.values[index], (value: unknown) => void (states.values[index] = value)];
  },
  useSyncExternalStore: () => states.ready,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("@/lib/analytics-client", () => ({ sendEvent: vi.fn() }));

import { sendEvent } from "@/lib/analytics-client";
import { SHOWN_WORDING } from "@/lib/join/request";
import { Done } from "./done";
import { JoinForm } from "./join-form";

type Props = Record<string, unknown> & { children?: ReactNode };

function find(node: ReactNode, match: (e: ReactElement<Props>) => boolean): ReactElement<Props>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<Props>(child)) return [];
    return [...(match(child) ? [child] : []), ...find(child.props.children, match)];
  });
}

// The component's tree as the state now stands. phone, leftPhone, contact, texts: its first states.
function render(bankLinked = false) {
  states.at = 0;
  return JoinForm({ bankLinked }) as ReactElement<Props>;
}
const fill = (phone: string, contact: boolean, texts: boolean) => {
  render();
  states.values.splice(0, 4, phone, false, contact, texts);
};
const button = (bankLinked = false) =>
  find(render(bankLinked), (e) => e.type === "button")[0] as ReactElement<{
    disabled: boolean;
    onClick: () => Promise<void>;
  }>;
const boxes = () => find(render(), (e) => e.type === "input" && e.props.type === "checkbox");

type Created = {
  onSuccess: (token: string, meta: object) => Promise<void>;
  onExit: (error: unknown) => void;
};

describe("the sign-up form", () => {
  let created: Created | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;
  const answer = (ok: boolean, body: object = {}) => ({ ok, json: async () => body });
  const asked = () => fetchMock.mock.calls.map(([url]) => url);

  beforeEach(() => {
    vi.clearAllMocks();
    states.values = [];
    states.ready = true;
    created = undefined;
    vi.stubGlobal("window", {
      Plaid: {
        create: (config: Created) => {
          created = config;
          return { open: () => undefined };
        },
      },
    });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts with both boxes unticked and the button off", () => {
    expect(boxes().map((b) => b.props.checked)).toEqual([false, false]);
    expect(button().props.disabled).toBe(true);
  });

  it.each([
    ["", true, true],
    ["555-0123", true, true],
    ["650-555-0123", false, true],
    ["650-555-0123", true, false],
    ["650-555-0123", false, false],
  ])("keeps the button off with number %j and boxes %s, %s", (phone, contact, texts) => {
    fill(phone, contact, texts);
    expect(button().props.disabled).toBe(true);
  });

  it("turns the button on with a valid number and both ticks", () => {
    fill("650-555-0123", true, true);
    expect(button().props.disabled).toBe(false);
  });

  it("stays off until the page's script has run", () => {
    fill("650-555-0123", true, true);
    states.ready = false;
    expect(button().props.disabled).toBe(true);
  });

  it("saves the consents before it asks for a link token, then links and finishes", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(true))
      .mockResolvedValueOnce(answer(true, { linkToken: "link-1" }))
      .mockResolvedValueOnce(answer(true, { itemId: "i1" }));
    fill("650-555-0123", true, true);
    await button().props.onClick();
    expect(asked()).toEqual(["/api/join/consent", "/api/plaid/link-token"]);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      phone: "650-555-0123",
      contact: true,
      texts: true,
      wording: SHOWN_WORDING,
    });
    await created!.onSuccess("public-1", { institution: { name: "Bank" } });
    expect(asked()[2]).toBe("/api/plaid/exchange");
    expect(sendEvent).toHaveBeenCalledWith("join_bank_linked");
    expect(render().type).toBe(Done);
  });

  it("opens no bank link when the consents weren't saved", async () => {
    fetchMock.mockResolvedValueOnce(answer(false, { error: "Tick both boxes first." }));
    fill("650-555-0123", true, true);
    await button().props.onClick();
    expect(asked()).toEqual(["/api/join/consent"]);
    expect(created).toBeUndefined();
    const alert = find(render(), (e) => e.props.role === "alert")[0]!;
    expect(alert.props.children).toBe("Tick both boxes first.");
  });

  it("opens no bank link when the save can't be reached", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    fill("650-555-0123", true, true);
    await button().props.onClick();
    expect(asked()).toEqual(["/api/join/consent"]);
    expect(button().props.disabled).toBe(false);
  });

  it("frees the button, with the words, when the exchange fails", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(true))
      .mockResolvedValueOnce(answer(true, { linkToken: "link-1" }))
      .mockResolvedValueOnce(answer(false, { error: "Linking didn't finish. Please try again." }));
    fill("650-555-0123", true, true);
    await button().props.onClick();
    await created!.onSuccess("public-1", {});
    expect(sendEvent).toHaveBeenCalledWith("link_failed");
    expect(sendEvent).not.toHaveBeenCalledWith("join_bank_linked");
    expect(render().type).not.toBe(Done);
    expect(button().props.disabled).toBe(false);
  });

  it("only saves the consents for someone whose bank is already linked", async () => {
    fetchMock.mockResolvedValueOnce(answer(true));
    fill("650-555-0123", true, true);
    await button(true).props.onClick();
    expect(asked()).toEqual(["/api/join/consent"]);
    expect(render(true).type).toBe(Done);
  });

  it("never puts the number in an analytics event or an address", async () => {
    fetchMock.mockResolvedValueOnce(answer(true));
    fill("650-555-0123", true, true);
    await button(true).props.onClick();
    expect(JSON.stringify([vi.mocked(sendEvent).mock.calls, asked()])).not.toContain("0123");
    const input = find(render(true), (e) => e.type === "input" && e.props.type === "tel");
    expect(input).toHaveLength(0);
  });
});
