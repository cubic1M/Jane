import { FillSheetClient } from "@/components/fill-sheet-client";
import type { PageSheet } from "@/lib/prefill/view";

// The one component that shows any prefill entry (design note E): a page opens the sheet with
// sheetForPage (src/lib/prefill/view.ts) and hands the result here. A failed read is one plain
// sentence and the page's other parts go on; a sheet that is off for this person or has nothing to
// show draws nothing, so the page can keep its old kit. The sheet itself is drawn by the client
// island, from the view the server made.
export const OPEN_FAILED = "Jane couldn't open this just now. Try again.";

export function FillSheet({ result }: { result: PageSheet }) {
  if (result.state === "failed") {
    return (
      <p id="diy" role="alert" className="text-sm text-zinc-700 dark:text-zinc-300">
        {OPEN_FAILED}
      </p>
    );
  }
  if (result.state !== "ok") return null;
  return (
    <div id="diy" className="scroll-mt-8">
      <FillSheetClient initial={result.view} />
    </div>
  );
}
