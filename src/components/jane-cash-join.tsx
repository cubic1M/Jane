"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import {
  JANE_CASH_JOIN_FAILED,
  JANE_CASH_JOIN_LABEL,
  JANE_CASH_JOINED,
  JANE_CASH_NOTE,
  type JaneCashFrom,
} from "@/config/jane-cash";

// The Jane Cash waitlist's join (spec step 298): the button and its note, then the joined line once
// the tap is in. It posts to its own route, never /api/decisions, so a card it sits on stays
// unanswered, with its own buttons as they were. Its name is the label alone: no finding title,
// which carries the idle cash's dollar figure.
// - On an idle-cash card and its plan item, a line at the foot: the joined line stays there for
//   someone already on the list.
// - On /report, a small box like the trial feedback box, for someone not on the list: once they're
//   on it, the box shows the joined line until they leave the page (the page refreshes after the
//   tap, and the box keeps it), and isn't there the next time.

const LINE = "flex flex-col gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800";
const BOX =
  "flex flex-col gap-2 border border-zinc-300 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-950";
const BUTTON =
  "inline-flex min-h-11 items-center justify-center self-start rounded-full border border-zinc-300 px-5 py-2 text-center font-semibold hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900";

type State =
  { kind: "idle" } | { kind: "sending" } | { kind: "joined" } | { kind: "error"; message: string };

export function JaneCashJoin({
  joined,
  from,
}: {
  // Whether the person was on the list when the page was made.
  joined: boolean;
  // Where the join is, for its audit row and event: the card, the plan item or /report's box.
  from: JaneCashFrom;
}) {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });
  const noteId = useId();
  const box = from === "report";
  const look = box ? BOX : LINE;

  // One tap joins; the joined line shows once the server has it, and a refusal keeps the button.
  async function join() {
    setState({ kind: "sending" });
    let refused: string | null = JANE_CASH_JOIN_FAILED;
    try {
      const response = await fetch("/api/jane-cash/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from }),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: unknown; error?: unknown };
      if (response.ok && body.ok === true) refused = null;
      else if (typeof body.error === "string") refused = body.error;
    } catch {
      // The server couldn't be reached: the house's line stays.
    }
    if (refused !== null) {
      setState({ kind: "error", message: refused });
      return;
    }
    setState({ kind: "joined" });
    router.refresh();
  }

  if (state.kind === "joined" || (joined && !box)) {
    return (
      <div data-jane-cash-join="" className={look}>
        {/* Said aloud when it's this tap that joined; on a page made after, it's just there. */}
        <p role={state.kind === "joined" ? "status" : undefined} className="text-sm font-medium">
          {JANE_CASH_JOINED}
        </p>
      </div>
    );
  }
  // /report's box is only for someone not on the list.
  if (joined) return null;
  return (
    <div data-jane-cash-join="" className={look}>
      <button
        type="button"
        onClick={join}
        disabled={state.kind === "sending"}
        aria-describedby={noteId}
        className={BUTTON}
      >
        {JANE_CASH_JOIN_LABEL}
      </button>
      <p id={noteId} className="text-sm text-zinc-600 dark:text-zinc-400">
        {JANE_CASH_NOTE}
      </p>
      {state.kind === "error" && (
        <p role="alert" className="text-sm">
          {state.message}
        </p>
      )}
    </div>
  );
}
