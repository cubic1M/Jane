import type { AlpacaRailStatus } from "@/lib/connectors/alpaca/rail-status";
import { momentLabel } from "@/lib/day-label";
import { formatCents } from "@/lib/money";
import { AdminTable } from "../admin-table";

// Alpaca's sandbox rail on /admin/connectors (spec step 302, src/lib/connectors/alpaca/
// rail-status.ts): its two keys by name, set or missing (never a value), when each event stream was
// last read and its last event's time, the adapters' moves stuck in running or waiting on Alpaca,
// and the transfers that didn't go through or came back. Shown whether or not the adapters are
// registered, since the keys and the events cron are there either way.

const MUTED = "text-sm text-zinc-600 dark:text-zinc-400";
const when = (at: Date | null) =>
  at ? momentLabel(at, "America/Los_Angeles", { year: true }) : "never";

export const ago = (minutes: number | null) =>
  minutes === null
    ? "never read"
    : minutes < 60
      ? `${minutes} min ago`
      : minutes < 48 * 60
        ? `${Math.floor(minutes / 60)} h ago`
        : `${Math.floor(minutes / (24 * 60))} days ago`;

export function AlpacaRail({ rail }: { rail: AlpacaRailStatus }) {
  return (
    <section className="flex flex-col gap-3" data-alpaca-rail="">
      <h2 className="text-xl font-semibold">Alpaca&apos;s sandbox</h2>
      <p className={MUTED}>
        Test accounts at Alpaca&apos;s Broker API sandbox, for sample people only. Its two keys
        (names, never a value), when each event stream was last read, moves stuck or waiting on
        Alpaca, and transfers that didn&apos;t go through or came back.
      </p>
      <p className={MUTED} data-alpaca-keys="">
        {rail.keys.map((k) => `${k.name} ${k.set ? "set" : "missing"}`).join(", ")}
      </p>
      <AdminTable
        data-alpaca-streams=""
        head={["Event stream", "Last read", "Last event"]}
        rows={rail.streams.map((s) => ({
          key: s.stream,
          cells: [s.stream, ago(s.minutesSinceRead), when(s.eventAt)],
        }))}
      />
      <p className={MUTED} data-alpaca-moves="">
        Stuck in running: {rail.stuck}. Waiting on Alpaca: {rail.waiting}.
      </p>
      {rail.bounced.length === 0 ? (
        <p className={MUTED}>No transfer failed or came back.</p>
      ) : (
        <AdminTable
          data-alpaca-bounced=""
          head={["Move", "Kind", "Amount", "Status", "Note", "When"]}
          rows={rail.bounced.map((b) => ({
            key: b.id,
            cells: [b.id, b.kind, formatCents(b.amountCents), b.status, b.note ?? "", when(b.at)],
          }))}
        />
      )}
    </section>
  );
}
