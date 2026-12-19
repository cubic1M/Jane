import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JANE_CASH_JOIN_LABEL, JANE_CASH_JOINED, JANE_CASH_NOTE } from "@/config/jane-cash";

// The Jane Cash waitlist's join (spec step 298) on an idle-cash card, its plan item and /report's
// box. No DOM here: React's state hook is replaced by a recorder and the component is called as a
// function, so its button can be pressed by hand and the next render drawn from what was recorded.
const hooks = vi.hoisted(() => ({ states: [] as unknown[], at: 0, refresh: vi.fn() }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = hooks.at++;
      if (!(index in hooks.states)) hooks.states[index] = initial;
      return [hooks.states[index], (value: unknown) => void (hooks.states[index] = value)];
    },
    useId: () => "join-note",
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: hooks.refresh }),
}));

import { JaneCashJoin } from "./jane-cash-join";

type Props = Parameters<typeof JaneCashJoin>[0];
type Button = { onClick: () => Promise<void>; disabled: boolean };

// One render, its hooks asked for in the same order each time.
const draw = (props: Props) => {
  hooks.at = 0;
  return JaneCashJoin(props) as ReactElement;
};
const html = (props: Props) => renderToStaticMarkup(draw(props));
// The join button in a render, to press, or null when there's none.
function buttonIn(node: unknown): Button | null {
  if (Array.isArray(node)) return node.map(buttonIn).find(Boolean) ?? null;
  if (!isValidElement(node)) return null;
  const props = node.props as Button & { children?: unknown };
  return node.type === "button" ? props : buttonIn(props.children);
}
const answer = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const NOTE = JANE_CASH_NOTE.replace(/'/g, "&#x27;");
const JOINED = JANE_CASH_JOINED.replace(/'/g, "&#x27;");
const FROM_CARD: Props = { joined: false, from: "card" };

describe("the Jane Cash waitlist's join", () => {
  beforeEach(() => {
    hooks.states.length = 0;
    hooks.refresh.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is a button named by its label alone, a finger tall, described by its note", () => {
    const shown = html(FROM_CARD);
    expect(shown).toMatch(
      new RegExp(`<button type="button"[^>]*>${JANE_CASH_JOIN_LABEL}</button>`),
    );
    expect(shown).toMatch(/<button[^>]*class="[^"]*\bmin-h-11\b/);
    expect(shown).toContain('aria-describedby="join-note"');
    expect(shown).toContain(
      `<p id="join-note" class="text-sm text-zinc-600 dark:text-zinc-400">${NOTE}</p>`,
    );
    expect(shown).not.toContain("role=");
  });

  it("shows the joined line, and no button, to someone already on the list", () => {
    const shown = html({ joined: true, from: "plan" });
    expect(shown).toContain(JOINED);
    expect(shown).not.toContain("<button");
    expect(shown).not.toContain("role=");
  });

  it("posts where it is to its own route, never /api/decisions, then shows the joined line", async () => {
    for (const from of ["card", "plan"] as const) {
      hooks.states.length = 0;
      hooks.refresh.mockClear();
      const sent = vi.fn(async () => answer(200, { ok: true, added: true }));
      vi.stubGlobal("fetch", sent);
      await buttonIn(draw({ joined: false, from }))!.onClick();
      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent).toHaveBeenCalledWith("/api/jane-cash/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from }),
      });
      // The pages refresh, as the card's own buttons do; the line is said aloud.
      expect(hooks.refresh).toHaveBeenCalledTimes(1);
      const after = html({ joined: false, from });
      expect(after).toContain(`<p role="status" class="text-sm font-medium">${JOINED}</p>`);
      expect(after).not.toContain("<button");
    }
  });

  it("takes a second join as joined: the list already had them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(200, { ok: true, added: false })),
    );
    await buttonIn(draw(FROM_CARD))!.onClick();
    expect(html(FROM_CARD)).toContain(JOINED);
  });

  it("is off while the join is on its way", async () => {
    let reply: (value: unknown) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise((resolve) => (reply = resolve))),
    );
    const pressed = buttonIn(draw(FROM_CARD))!.onClick();
    expect(buttonIn(draw(FROM_CARD))!.disabled).toBe(true);
    reply(answer(200, { ok: true, added: true }));
    await pressed;
    expect(html(FROM_CARD)).toContain(JOINED);
  });

  it("keeps the button, with the server's reason, when it refuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer(429, { error: "Too many requests. Please wait a moment and try again." }),
      ),
    );
    await buttonIn(draw(FROM_CARD))!.onClick();
    const after = html(FROM_CARD);
    expect(buttonIn(draw(FROM_CARD))!.disabled).toBe(false);
    expect(after).toContain(`>${JANE_CASH_JOIN_LABEL}</button>`);
    expect(after).toContain(
      '<p role="alert" class="text-sm">Too many requests. Please wait a moment and try again.</p>',
    );
    expect(after).not.toContain(JOINED);
    expect(hooks.refresh).not.toHaveBeenCalled();
  });

  it("keeps the button, with one line, when the server can't be reached or doesn't say why", async () => {
    const failures = [
      () => Promise.reject(new Error("offline")),
      async () => ({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError("not JSON");
        },
      }),
      async () => answer(200, {}),
    ];
    for (const failure of failures) {
      hooks.states.length = 0;
      vi.stubGlobal("fetch", vi.fn(failure));
      await buttonIn(draw(FROM_CARD))!.onClick();
      const after = html(FROM_CARD);
      expect(after).toContain(`>${JANE_CASH_JOIN_LABEL}</button>`);
      expect(after).toContain(
        '<p role="alert" class="text-sm">That didn&#x27;t go through. Try again.</p>',
      );
    }
    expect(hooks.refresh).not.toHaveBeenCalled();
  });
});

// /report's box (spec step 298): built like the trial feedback box, for someone not on the list.
describe("the Jane Cash waitlist's box on /report", () => {
  const FROM_REPORT: Props = { joined: false, from: "report" };

  beforeEach(() => {
    hooks.states.length = 0;
    hooks.refresh.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is a box like the trial feedback box, with the button and the same note", () => {
    const shown = html(FROM_REPORT);
    expect(shown).toMatch(/^<div data-jane-cash-join="" class="[^"]*\bborder\b[^"]*\bp-4\b/);
    expect(shown).toMatch(
      new RegExp(`<button type="button"[^>]*>${JANE_CASH_JOIN_LABEL}</button>`),
    );
    expect(shown).toMatch(/<button[^>]*class="[^"]*\bmin-h-11\b/);
    expect(shown).toContain('aria-describedby="join-note"');
    expect(shown).toContain(`>${NOTE}</p>`);
    expect(shown).not.toContain(JOINED);
  });

  it("isn't there for someone already on the list", () => {
    expect(draw({ joined: true, from: "report" })).toBeNull();
  });

  it("posts from the report, shows the joined line, and keeps it through the refresh that follows", async () => {
    const sent = vi.fn(async () => answer(200, { ok: true, added: true }));
    vi.stubGlobal("fetch", sent);
    await buttonIn(draw(FROM_REPORT))!.onClick();
    expect(sent).toHaveBeenCalledWith("/api/jane-cash/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "report" }),
    });
    expect(hooks.refresh).toHaveBeenCalledTimes(1);
    const joined = `<p role="status" class="text-sm font-medium">${JOINED}</p>`;
    expect(html(FROM_REPORT)).toContain(joined);
    // The page made again now has them on the list: the same box keeps saying so, with no button.
    const refreshed = html({ joined: true, from: "report" });
    expect(refreshed).toContain(joined);
    expect(refreshed).not.toContain("<button");
    // The next visit starts afresh: no box.
    hooks.states.length = 0;
    expect(draw({ joined: true, from: "report" })).toBeNull();
  });

  it("keeps the button, with one line, when the join doesn't go through", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(403, { error: "Accept the Terms first." })),
    );
    await buttonIn(draw(FROM_REPORT))!.onClick();
    const after = html(FROM_REPORT);
    expect(after).toContain(`>${JANE_CASH_JOIN_LABEL}</button>`);
    expect(after).toContain('<p role="alert" class="text-sm">Accept the Terms first.</p>');
    expect(after).not.toContain(JOINED);
    expect(hooks.refresh).not.toHaveBeenCalled();
  });
});
