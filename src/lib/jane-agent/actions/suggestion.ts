import { STEP_LINK_LABEL } from "@/config/suggestion-step";
import { SuggestionError, answerSuggestion, explainSuggestion } from "@/lib/suggestions";
import { snapshotBeforeNo } from "@/lib/suggestion-take-back";
import { UNDO_NEVER } from "@/config/put-away";
import {
  ChatActionError,
  answeredElsewhere,
  putAwayUndo,
  type ActionContext,
  type ActionHandler,
} from "./handler";
import { openLink } from "../types";

// "Yes" and "Not for me" on one of Jane's suggestions (spec step 255), through
// answerSuggestion. A no is for good: the nightly scan never offers it again.

function keyOf({ message }: ActionContext) {
  const key = message.refs.suggestion;
  if (!key) throw new ChatActionError("failed", "Something went wrong. Ask me again.");
  return key;
}

function handler(id: "suggestion.yes" | "suggestion.no", answer: "yes" | "no"): ActionHandler {
  return {
    id,
    on: "open",
    async run(context) {
      try {
        const key = keyOf(context);
        const options = { client: context.client, now: context.now };
        // A no can be taken back from the line left where its card was: what it changes is
        // read first (src/lib/suggestion-take-back.ts).
        const before =
          answer === "no"
            ? await snapshotBeforeNo(context.userId, key, { client: context.client })
            : null;
        const out = await answerSuggestion(context.userId, key, answer, options);
        return answer === "yes"
          ? {
              answeredWith: context.action.label,
              note: "Good. Here's where to do it.",
              actions: [openLink(STEP_LINK_LABEL, out.actionHref)],
            }
          : {
              answeredWith: context.action.label,
              note: "OK, I won't bring that up again.",
              ...(before
                ? putAwayUndo(context.message, UNDO_NEVER, context.now, { undoNo: before })
                : {}),
            };
      } catch (error) {
        if (error instanceof SuggestionError) throw answeredElsewhere(error.message);
        throw error;
      }
    },
  };
}

export const suggestionYes = handler("suggestion.yes", "yes");
export const suggestionNo = handler("suggestion.no", "no");

// "Why?": the short card gives way to the whole explanation in place. The message stays open
// with its other buttons; nothing is decided.
export const suggestionWhy: ActionHandler = {
  id: "suggestion.why",
  on: "open",
  async run(context) {
    try {
      const body = await explainSuggestion(context.userId, keyOf(context), {
        client: context.client,
      });
      return {
        status: "open",
        answeredWith: null,
        body,
        refs: context.message.refs,
        actions: context.message.actions.filter((a) => a.id !== "suggestion.why"),
      };
    } catch (error) {
      if (error instanceof SuggestionError) throw answeredElsewhere(error.message);
      throw error;
    }
  },
};
