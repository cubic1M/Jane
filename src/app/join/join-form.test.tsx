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
vi.mock("@/lib/auth-actions", () => ({ joinWithAnotherEmail: vi.fn() }));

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

// What the server said when the page loaded.
let loaded: { savedPhone: string | null; finished: boolean } = {
  savedPhone: null,
  finished: false,
};

// The component's tree as the state now stands. phone, leftPhone, contact, texts: its first states.
function render(bankLinked = false) {
  states.at = 0;
  return JoinForm({ email: "sam@example.test", bankLinked, ...loaded }) as ReactElement<Props>;
}
const fill = (phone: string, contact: boolean, texts: boolean) => {
  render();
  states.values.splice(0, 4, phone, false, contact, texts);
};
const button = (bankLinked = false) =>
  find(render(bankLinked), (e) => e.type === "button")[0] as ReactElement<{
    disabled: boolean;
  }>;
const boxes = () => find(render(), (e) => e.type === "input" && e.props.type === "checkbox");
// The form sent, as the button or Enter sends it.
const focused: string[] = [];
const submitted = (preventDefault: () => void = () => undefined) => ({
  preventDefault,
  currentTarget: {
    elements: { namedItem: (name: string) => ({ focus: () => focused.push(name) }) },
  },
});
const send = (bankLinked = false) => {
  const [form] = find(render(bankLinked), (e) => e.type === "form");
  return (form!.props.onSubmit as (e: object) => unknown)(submitted());
};
const field = (id: string) => find(render(), (e) => e.props.id === id)[0];

type Created = {
  onSuccess: (token: string, meta: object) => Promise<void>;
  onExit: (error: unknown) => void;
};

describe("the sign-up form", () => {
  let created: Created | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;
  const answer = (ok: boolean, body: object = {}, status = ok ? 200 : 500) => ({
    ok,
    status,
    json: async () => body,
  });
  const asked = () => fetchMock.mock.calls.map(([url]) => url);

  beforeEach(() => {
    vi.clearAllMocks();
    loaded = { savedPhone: null, finished: false };
    states.values = [];
    focused.length = 0;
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

  it("starts with both boxes unticked and nothing said against them", () => {
    expect(boxes().map((b) => b.props.checked)).toEqual([false, false]);
    expect(boxes().map((b) => b.props["aria-invalid"])).toEqual([undefined, undefined]);
    expect(field("join-boxes-error")).toBeUndefined();
    expect(field("join-phone-hint")!.props.children).toBe("Where Jane texts you.");
    expect(button().props.disabled).toBe(false);
  });

  it.each([
    ["", true, true],
    ["555-0123", true, true],
    ["650-555-0123", false, true],
    ["650-555-0123", true, false],
    ["650-555-0123", false, false],
  ])("sends nothing with number %j and boxes %s, %s", async (phone, contact, texts) => {
    fill(phone, contact, texts);
    await send();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["", false, false, "Type your mobile number.", "Tick both boxes to continue.", "phone"],
    ["555-0123", true, true, "Enter a 10-digit US phone number.", undefined, "phone"],
    ["650-555-0123", false, true, undefined, "Tick both boxes to continue.", "contact"],
    ["650-555-0123", true, false, undefined, "Tick both boxes to continue.", "texts"],
  ])(
    "says under the fields what is missing from %j, %s, %s and goes to the first",
    async (phone, contact, texts, phoneWords, boxWords, first) => {
      fill(phone, contact, texts);
      await send();
      expect(field("join-phone-hint")!.props.children).toBe(phoneWords ?? "Where Jane texts you.");
      expect(field("join-boxes-error")?.props.children).toBe(boxWords);
      const tel = find(render(), (e) => e.props.type === "tel")[0]!;
      expect(tel.props["aria-invalid"]).toBe(phoneWords ? true : undefined);
      expect(boxes().map((b) => b.props["aria-invalid"])).toEqual(
        [contact, texts].map((ticked) => (boxWords && !ticked ? true : undefined)),
      );
      expect(boxes().map((b) => b.props["aria-describedby"])).toEqual(
        [contact, texts].map((ticked) => (boxWords && !ticked ? "join-boxes-error" : undefined)),
      );
      expect(focused).toEqual([first]);
    },
  );

  it("drops each message once its field is put right", async () => {
    fill("", false, false);
    await send();
    states.values[0] = "650-555-0123";
    expect(field("join-phone-hint")!.props.children).toBe("Where Jane texts you.");
    expect(field("join-boxes-error")).toBeDefined();
    states.values.splice(2, 2, true, true);
    expect(field("join-boxes-error")).toBeUndefined();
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
    await send();
    expect(asked()).toEqual(["/api/join/consent", "/api/plaid/link-token"]);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      phone: "650-555-0123",
      contact: true,
      texts: true,
      wording: SHOWN_WORDING,
      // Whose page this is, for the server to hold against who is signed in.
      account: "sam@example.test",
    });
    await created!.onSuccess("public-1", { institution: { name: "Bank" } });
    expect(asked()[2]).toBe("/api/plaid/exchange");
    expect(sendEvent).toHaveBeenCalledWith("join_bank_linked");
    expect(render().type).toBe(Done);
  });

  it("opens no bank link when the consents weren't saved", async () => {
    fetchMock.mockResolvedValueOnce(answer(false, { error: "Tick both boxes first." }));
    fill("650-555-0123", true, true);
    await send();
    expect(asked()).toEqual(["/api/join/consent"]);
    expect(created).toBeUndefined();
    const alert = find(render(), (e) => e.props.role === "alert")[0]!;
    expect(alert.props.children).toBe("Tick both boxes first.");
  });

  it("opens no bank link when the save can't be reached", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    fill("650-555-0123", true, true);
    await send();
    expect(asked()).toEqual(["/api/join/consent"]);
    expect(button().props.disabled).toBe(false);
  });

  it("frees the button, with the words, when the exchange fails", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(true))
      .mockResolvedValueOnce(answer(true, { linkToken: "link-1" }))
      .mockResolvedValueOnce(answer(false, { error: "Linking didn't finish. Please try again." }));
    fill("650-555-0123", true, true);
    await send();
    await created!.onSuccess("public-1", {});
    expect(sendEvent).toHaveBeenCalledWith("link_failed");
    expect(sendEvent).not.toHaveBeenCalledWith("join_bank_linked");
    expect(render().type).not.toBe(Done);
    expect(button().props.disabled).toBe(false);
  });

  it("only saves the consents for someone whose bank is already linked", async () => {
    fetchMock.mockResolvedValueOnce(answer(true));
    fill("650-555-0123", true, true);
    await send(true);
    expect(asked()).toEqual(["/api/join/consent"]);
    expect(render(true).type).toBe(Done);
  });

  it("never puts the number in an analytics event or an address", async () => {
    fetchMock.mockResolvedValueOnce(answer(true));
    fill("650-555-0123", true, true);
    await send(true);
    expect(JSON.stringify([vi.mocked(sendEvent).mock.calls, asked()])).not.toContain("0123");
    const input = find(render(true), (e) => e.type === "input" && e.props.type === "tel");
    expect(input).toHaveLength(0);
  });

  const open = async () => {
    fetchMock
      .mockResolvedValueOnce(answer(true))
      .mockResolvedValueOnce(answer(true, { linkToken: "link-1" }));
    fill("650-555-0123", true, true);
    await send();
  };

  it("says what to do when Plaid's window closes with an error, and frees the button", async () => {
    await open();
    created!.onExit({ error_code: "INVALID_LINK_TOKEN" });
    const alert = find(render(), (e) => e.props.role === "alert")[0]!;
    expect(alert.props.children).toBe("Linking didn't finish. Please try again.");
    expect(sendEvent).toHaveBeenCalledWith("link_failed");
    expect(button().props.disabled).toBe(false);
  });

  it("says nothing when the person simply closes Plaid's window", async () => {
    await open();
    created!.onExit(null);
    expect(find(render(), (e) => e.props.role === "alert")).toHaveLength(0);
    expect(sendEvent).not.toHaveBeenCalledWith("link_failed");
    expect(button().props.disabled).toBe(false);
  });

  describe("Enter in the number field", () => {
    const enter = async () => {
      const [form] = find(render(), (e) => e.type === "form");
      expect(form, "the fields and the button are one form").toBeDefined();
      expect(find(form!, (e) => e.type === "input" && e.props.type === "tel")).toHaveLength(1);
      const preventDefault = vi.fn();
      await (form!.props.onSubmit as (e: object) => unknown)(submitted(preventDefault));
      expect(preventDefault).toHaveBeenCalled();
    };

    it("does what the button does", async () => {
      fetchMock.mockResolvedValueOnce(answer(true));
      fill("650-555-0123", true, true);
      expect(button().props).toMatchObject({ type: "submit" });
      await enter();
      expect(asked()[0]).toBe("/api/join/consent");
    });

    it("asks nothing until the number is good and both boxes are ticked", async () => {
      fill("650-555-0123", true, false);
      await enter();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("can never put the number in an address, even before the script has run", () => {
      expect(find(render(), (e) => e.type === "form")[0]?.props.method).toBe("post");
    });
  });

  describe("from the end screen", () => {
    const end = () => render() as ReactElement<{ phone: string; onChange: () => void }>;
    const change = () => end().props.onChange();
    const phoneField = () =>
      find(render(), (e) => e.type === "input" && e.props.type === "tel")[0] as ReactElement<{
        value: string;
        onChange: (e: { target: { value: string } }) => void;
      }>;
    const tick = (index: number) =>
      (boxes()[index]!.props.onChange as (e: object) => void)({ target: { checked: true } });
    const buttons = () => find(render(), (e) => e.type === "button");

    beforeEach(() => {
      loaded = { savedPhone: "+16505550123", finished: true };
    });

    it("brings the form back with the number filled in and both boxes to tick again", () => {
      expect(end().type).toBe(Done);
      expect(end().props.phone).toBe("+16505550123");
      change();
      expect(render().type).not.toBe(Done);
      expect(phoneField().props.value).toBe("(650) 555-0123");
      expect(boxes().map((b) => b.props.checked)).toEqual([false, false]);
      expect(field("join-boxes-error")).toBeUndefined();
    });

    it("saves nothing with a box unticked, says so, and forgets it next time", async () => {
      change();
      tick(0);
      await send();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(field("join-boxes-error")!.props.children).toBe("Tick both boxes to continue.");
      expect(focused).toEqual(["texts"]);
      (buttons()[1]!.props.onClick as () => void)();
      change();
      expect(field("join-boxes-error")).toBeUndefined();
    });

    it("saves the new number and finishes without opening Plaid, whatever the page loaded with", async () => {
      fetchMock.mockResolvedValueOnce(answer(true));
      change();
      phoneField().props.onChange({ target: { value: "650-555-0177" } });
      tick(0);
      tick(1);
      await send();
      expect(asked()).toEqual(["/api/join/consent"]);
      expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({
        phone: "650-555-0177",
        contact: true,
        texts: true,
      });
      expect(created).toBeUndefined();
      expect(end().type).toBe(Done);
      expect(end().props.phone).toBe("+16505550177");
    });

    it("goes back with the old number, asking nothing", () => {
      change();
      phoneField().props.onChange({ target: { value: "650-555-0177" } });
      (buttons()[1]!.props.onClick as () => void)();
      expect(end().type).toBe(Done);
      expect(end().props.phone).toBe("+16505550123");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // Changing the number, with the save refused (a 4xx: nothing written), broken (a 5xx) or lost,
    // and, if the page asks, what the server says is stored (null: it can't be asked).
    const changeAndSend = async (
      post: "refused" | "broken" | "lost",
      stored: { phone: string; finished: boolean } | null,
    ) => {
      if (post === "lost") fetchMock.mockRejectedValueOnce(new Error("offline"));
      else {
        const status = post === "refused" ? 429 : 500;
        fetchMock.mockResolvedValueOnce(answer(false, { error: "That didn't save." }, status));
      }
      if (stored) fetchMock.mockResolvedValueOnce(answer(true, stored));
      else fetchMock.mockRejectedValueOnce(new Error("offline"));
      change();
      phoneField().props.onChange({ target: { value: "650-555-0177" } });
      tick(0);
      tick(1);
      await send();
    };
    const keep = () => buttons()[1];
    const alert = () => find(render(), (e) => e.props.role === "alert")[0]?.props.children;

    it("keeps the old number on record when the server refused the save", async () => {
      await changeAndSend("refused", null);
      // Refused before anything was written: nothing to ask.
      expect(asked()).toEqual(["/api/join/consent"]);
      expect(render().type).not.toBe(Done);
      expect(alert()).toBe("That didn't save.");
      (keep()!.props.onClick as () => void)();
      expect(end().props.phone).toBe("+16505550123");
    });

    it.each(["broken", "lost"] as const)(
      "shows the new number when the save was %s but the server holds it",
      async (post) => {
        await changeAndSend(post, { phone: "+16505550177", finished: true });
        expect(asked()).toEqual(["/api/join/consent", "/api/join/consent"]);
        expect(end().type).toBe(Done);
        expect(end().props.phone).toBe("+16505550177");
      },
    );

    // It may yet be written: a read made now can't say which number will be held.
    it.each([
      ["lost", "+16505550123"],
      ["broken", "+16505550123"],
      ["lost", "+16505550188"],
    ] as const)(
      "offers no old number when the save was %s and the server holds %s",
      async (post, phone) => {
        await changeAndSend(post, { phone, finished: true });
        expect(render().type).not.toBe(Done);
        expect(keep()).toBeUndefined();
        expect(alert()).toContain("Reload the page to see what's saved.");
      },
    );

    it("offers no old number when it can't ask what is stored", async () => {
      await changeAndSend("lost", null);
      expect(keep()).toBeUndefined();
      expect(alert()).toContain("Reload the page to see what's saved.");
    });
  });
});
