import { Suspense } from "react";
import { LoadingBar } from "@/components/loading-bar";
import { logAudit } from "@/lib/audit";
import { connectorStatus, type AdapterStatus } from "@/lib/connectors/status";
import { stuckActions, type StuckAction } from "@/lib/connectors/stuck";
import { CONNECTOR_STUCK_MINUTES } from "@/config/connectors";
import { formatCents } from "@/lib/money";
import { markStuckAction } from "./actions";
import { momentLabel } from "@/lib/day-label";
import { requireAdmin } from "@/lib/session";
import { AdminNav } from "../admin-nav";
import { AdminTable } from "../admin-table";
import { AlpacaRail } from "./alpaca-rail";

// The permission core on one page (spec step 309, src/lib/connectors/status.ts): each adapter, who
// it's open to by the same locks the app uses, its key names set or missing (never a value), how
// many people have it allowed, its last move and last failure (trial people in none of these); the
// live AI grants by AI; Alpaca's sandbox rail (step 302); and moves stuck in running, to mark once
// checked with the partner. Reverses part of Lean cut 8 (#2473) by the founders' decision of
// 2026-12-18.

const MUTED = "text-sm text-zinc-600 dark:text-zinc-400";

const WHO: Record<string, string> = {
  off: "off (the core's switch)",
  killed: "killed",
  trial: "not for trials",
  sandbox_for_samples: "sample people only",
  real_for_real: "real people only",
  switched_off: "not in REAL_CONNECTORS",
  no_real_actions: "no actions on real accounts",
  no_real_money: "waits for REAL_MONEY_MOVEMENT",
  no_real_trading: "waits for REAL_TRADING",
  needs_review: "waits for human review",
};
const who = (reason: string | null) => (reason === null ? "open" : (WHO[reason] ?? reason));
const when = (at: Date | null) =>
  at ? momentLabel(at, "America/Los_Angeles", { year: true }) : "never";
const REACH = { none: " (twin, calls nobody)", sandbox: " (sandbox)", real: "" } as const;

function Row(s: AdapterStatus) {
  return {
    key: s.id,
    cells: [
      <span key="n" className="flex flex-col">
        <span>{s.name}</span>
        <span className={MUTED}>
          {s.id}
          {REACH[s.reach]}
        </span>
      </span>,
      who(s.trialPeople),
      who(s.samplePeople),
      who(s.realPeople),
      s.keys.length === 0
        ? "none needed"
        : s.keys.map((k) => `${k.name} ${k.set ? "set" : "missing"}`).join(", "),
      <span key="c" className="tabular-nums">
        {s.allowed}
      </span>,
      when(s.lastMove),
      s.lastFailure ? `${when(s.lastFailure.at)}: ${s.lastFailure.reason}` : "none",
    ],
  };
}

function StuckRow(a: StuckAction) {
  const mark = (outcome: "succeeded" | "failed", label: string) => (
    <form action={markStuckAction}>
      <input type="hidden" name="actionId" value={a.id} />
      <input type="hidden" name="outcome" value={outcome} />
      <button type="submit" className="underline">
        {label}
      </button>
    </form>
  );
  return {
    key: a.id,
    cells: [
      <span key="a" className="flex flex-col">
        <span>{a.kind}</span>
        <span className={MUTED}>
          {a.id}
          {a.simulated ? " (simulated)" : ""}
        </span>
      </span>,
      a.connectorId,
      a.userId,
      formatCents(a.amountCents),
      a.externalRef ?? "none",
      when(a.since),
      <span key="m" className="flex gap-3">
        {mark("succeeded", "Mark done")}
        {mark("failed", "Mark failed")}
      </span>,
    ],
  };
}

async function Connectors() {
  const admin = await requireAdmin();
  const [{ adapters, grants, alpaca }, stuck] = await Promise.all([
    connectorStatus(),
    stuckActions(),
  ]);
  await logAudit({ type: "admin", id: admin.id }, "admin_viewed_connectors", null, {});
  if (stuck.length > 0) {
    await logAudit({ type: "admin", id: admin.id }, "admin_viewed_stuck_actions", null, {
      count: stuck.length,
    });
  }
  return (
    <>
      <AdminNav email={admin.email} />
      <h1 className="text-3xl font-semibold tracking-tight">Connectors</h1>
      <p className={MUTED}>
        Who each adapter is open to now, by the same locks the app uses; key names set or missing,
        never a value; people who have it allowed; and its last move and last failure across
        everyone but trial people, who are in no count here. No real adapter exists: every
        real-money lock is shut in code.
      </p>
      {adapters.length === 0 ? (
        <p className={MUTED} data-connectors="">
          No adapter is registered yet.
        </p>
      ) : (
        <AdminTable
          data-connectors=""
          head={[
            "Adapter",
            "Trial people",
            "Sample people",
            "Real people",
            "Keys",
            "Allowed",
            "Last move",
            "Last failure",
          ]}
          rows={adapters.map(Row)}
        />
      )}
      <h2 className="text-xl font-semibold">AI grants</h2>
      {grants.length === 0 ? (
        <p className={MUTED}>No live grant.</p>
      ) : (
        <ul className={MUTED} data-grants="">
          {grants.map((g) => (
            <li key={g.grantee}>
              {g.grantee}: {g.live} live
            </li>
          ))}
        </ul>
      )}
      <AlpacaRail rail={alpaca} />
      <h2 className="text-xl font-semibold">Stuck in running</h2>
      <p className={MUTED}>
        Moves still running {CONNECTOR_STUCK_MINUTES} minutes after they started: the run stopped
        before the partner answered. Check at the partner first, then mark what you found. Marking
        moves no money and asks the partner nothing; it goes on the audit log.
      </p>
      {stuck.length === 0 ? (
        <p className={MUTED}>None.</p>
      ) : (
        <AdminTable
          data-stuck-actions=""
          head={["Move", "Adapter", "Person", "Amount", "Partner's ref", "Running since", "Mark"]}
          rows={stuck.map(StuckRow)}
        />
      )}
    </>
  );
}

// Never kept in the browser's memory (src/lib/page-cache.ts): every admin view goes on the access log.
export const unstable_dynamicStaleTime = 0;

export default function ConnectorsAdminPage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-10 sm:px-6">
      <Suspense fallback={<LoadingBar />}>
        <Connectors />
      </Suspense>
    </main>
  );
}
