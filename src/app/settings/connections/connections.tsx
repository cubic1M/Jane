import Link from "next/link";
import { connection } from "next/server";
import { AppHeader } from "@/components/app-header";
import { SubmitButton } from "@/components/submit-button";
import { connectionsView, type ConsentRow, type GrantRow } from "@/lib/connectors/consent";
import { listActions, type ActionRow } from "@/lib/connectors/pipeline";
import { momentLabel } from "@/lib/day-label";
import { formatCents } from "@/lib/money";
import { requireUser } from "@/lib/session";
import { timezoneOf } from "@/lib/today";
import {
  allowConnector,
  answerConnectorAction,
  cancelConnectorAction,
  revokeAccess,
  revokeConnector,
} from "./actions";

// Who can act on your account (spec step 309, docs/connectors.md): each AI's grant with its words,
// limits, end date, last use and a one-tap Revoke; each connection the same; and the moves, with the
// exact amount each waits for a yes on. It only reads: nothing here is set off by its render (no
// track, audit row, job or after()), and page.tsx keeps it out of the browser's memory.

const MUTED = "text-sm text-zinc-600 dark:text-zinc-400";
const LINK = "font-medium underline underline-offset-2 hover:no-underline";
const BUTTON =
  "relative h-10 rounded-full bg-zinc-900 px-4 text-sm font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900";
const ITEM =
  "flex flex-col gap-2 border-b border-zinc-200 py-3 last:border-b-0 dark:border-zinc-800";

function Scopes({ scopes }: { scopes: { scope: string; label: string }[] }) {
  return (
    <ul className="list-disc pl-5 text-sm">
      {scopes.map((s) => (
        <li key={s.scope}>{s.label}</li>
      ))}
    </ul>
  );
}

// Word for word what they agreed to, for their records.
function AgreedTo({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <details className="text-sm">
      <summary className={`cursor-pointer ${LINK}`}>What you agreed to</summary>
      <p className="whitespace-pre-line pt-2">{text}</p>
    </details>
  );
}

function Revoke({
  action,
  name,
  field,
  id,
}: {
  action: (formData: FormData) => Promise<void>;
  name: string;
  field: string;
  id: string;
}) {
  return (
    <form action={action}>
      <input type="hidden" name={field} value={id} />
      <SubmitButton className={`relative inline-flex min-h-11 items-center text-sm ${LINK}`}>
        Revoke<span className="sr-only">: {name}</span>
      </SubmitButton>
    </form>
  );
}

function GrantItem({ grant, timezone }: { grant: GrantRow; timezone: string }) {
  const day = (at: Date) => momentLabel(at, timezone, { year: true });
  const { perMoveCents, perDayCents, movesPerDay } = grant.limits;
  return (
    <li data-grant={grant.id} className={ITEM}>
      <span className="font-medium">{grant.grantee}</span>
      <p className={MUTED}>
        Allowed {day(grant.grantedAt)}.{" "}
        {grant.expiresAt === null
          ? null
          : grant.expired
            ? `Its permission ended ${day(grant.expiresAt)}.`
            : `Until ${day(grant.expiresAt)}.`}
      </p>
      <p className="text-sm" data-limits="">
        Up to {formatCents(perMoveCents)} a move and {formatCents(perDayCents)} a day, at most{" "}
        {movesPerDay} {movesPerDay === 1 ? "move" : "moves"} a day.
      </p>
      <p className={MUTED} data-last-use="">
        {grant.lastUsedAt ? `Last used ${day(grant.lastUsedAt)}.` : "Not used yet."}
      </p>
      <Scopes scopes={grant.scopes} />
      <AgreedTo text={grant.shownText} />
      <Revoke action={revokeAccess} name={grant.grantee} field="grantId" id={grant.id} />
    </li>
  );
}

function ConnectionItem({ row, timezone }: { row: ConsentRow; timezone: string }) {
  const day = (at: Date) => momentLabel(at, timezone, { year: true });
  return (
    <li data-connector={row.connectorId} className={ITEM}>
      <span className="font-medium">{row.connectorName}</span>
      <p className={MUTED}>
        Allowed since {day(row.grantedAt)}
        {row.lastUsedAt && <>. Last used {day(row.lastUsedAt)}</>}
      </p>
      <Scopes scopes={row.scopes} />
      <AgreedTo text={row.shownText} />
      <Revoke
        action={revokeConnector}
        name={row.connectorName}
        field="connectorId"
        id={row.connectorId}
      />
    </li>
  );
}

const STATUS_WORDS: Record<string, string> = {
  approved: "You said yes. It runs after a short wait, and you can cancel until then.",
  running: "Running now.",
  partner_pending: "Sent. Waiting to hear back.",
  handed_off: "Your steps are ready. The last one is yours.",
  succeeded: "Done.",
  failed: "It didn't go through.",
  cancelled: "Cancelled.",
  declined: "You said no.",
  refused: "Jane stopped it before it ran.",
  reversed: "Taken back by the other side.",
  undone: "It didn't hold. Jane will tell you what's next.",
};

function MoveItem({
  move,
  on,
  proposedBy,
}: {
  move: ActionRow;
  on: boolean;
  proposedBy: string | null;
}) {
  const waiting = move.status === "awaiting_yes";
  const amount = formatCents(move.amountCents);
  // A move waiting for its yes can always be stopped: No while the core is on (Yes and No need it),
  // Cancel while it's off. After the yes, Cancel shows only while it still works: in the hold, or
  // while the partner takes it back.
  const cancellable = waiting ? !on : move.cancellable;
  return (
    <li data-action={move.id} className={ITEM}>
      <span className="font-medium">{move.summary}</span>
      {proposedBy && <p className={MUTED}>Proposed by {proposedBy}.</p>}
      {move.simulated && <p className={MUTED}>Simulated: nothing real happens.</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
        {move.steps.map((step) => (
          <div key={step.label} className="contents">
            <dt className={MUTED}>{step.label}</dt>
            <dd>{step.value}</dd>
          </div>
        ))}
      </dl>
      {waiting ? (
        on ? (
          <form action={answerConnectorAction} className="flex flex-wrap gap-3">
            <input type="hidden" name="actionId" value={move.id} />
            <input type="hidden" name="amountCents" value={move.amountCents} />
            <input type="hidden" name="fingerprint" value={move.fingerprint} />
            <SubmitButton name="answer" value="yes" className={BUTTON}>
              Yes, {move.amountCents > 0 ? amount : "go ahead"}
            </SubmitButton>
            <SubmitButton name="answer" value="no" className={`relative min-h-10 text-sm ${LINK}`}>
              No
            </SubmitButton>
          </form>
        ) : (
          <p className="text-sm" data-waiting="">
            Waiting for your yes on {amount}.
          </p>
        )
      ) : (
        <p className={MUTED}>{move.note ?? STATUS_WORDS[move.status] ?? move.status}</p>
      )}
      {cancellable && (
        <form action={cancelConnectorAction}>
          <input type="hidden" name="actionId" value={move.id} />
          <SubmitButton className={`relative inline-flex min-h-11 items-center text-sm ${LINK}`}>
            Cancel<span className="sr-only">: {move.summary}</span>
          </SubmitButton>
        </form>
      )}
    </li>
  );
}

export async function ConnectionsContent() {
  await connection();
  const user = await requireUser();
  const [view, moves, timezone] = await Promise.all([
    connectionsView(user.id),
    listActions(user.id),
    timezoneOf(user.id),
  ]);
  const { on, available, current, grants, past } = view;
  const day = (at: Date) => momentLabel(at, timezone, { year: true });
  // Who proposed each move: the AI it came from, by its grant, live or revoked.
  const grantee = new Map<string, string>([
    ...grants.map((g) => [g.id, g.grantee] as const),
    ...past.map((p) => [p.id, p.name] as const),
  ]);
  return (
    <>
      <AppHeader user={user} />
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">Who can act on your account</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          Each AI and connection you&apos;ve allowed, what it may do and its limits. Jane asks for
          your yes on every move, for that exact amount. Revoke one and it stops at once, and
          anything it proposed that hasn&apos;t run is cancelled.
        </p>
      </div>

      {moves.length > 0 && (
        <section aria-labelledby="moves" className="flex flex-col gap-2">
          <h2 id="moves" className="text-lg font-semibold">
            Moves
          </h2>
          <ul className="flex flex-col">
            {moves.map((move) => (
              <MoveItem
                key={move.id}
                move={move}
                on={on}
                proposedBy={move.grantId ? (grantee.get(move.grantId) ?? null) : null}
              />
            ))}
          </ul>
        </section>
      )}

      {grants.length === 0 && current.length === 0 && (
        <p className={MUTED}>You haven&apos;t allowed any AI or connection to act on it.</p>
      )}

      {grants.length > 0 && (
        <section aria-labelledby="ais" className="flex flex-col gap-2">
          <h2 id="ais" className="text-lg font-semibold">
            AIs you&apos;ve allowed
          </h2>
          <ul className="flex flex-col">
            {grants.map((grant) => (
              <GrantItem key={grant.id} grant={grant} timezone={timezone} />
            ))}
          </ul>
        </section>
      )}

      {current.length > 0 && (
        <section aria-labelledby="connections" className="flex flex-col gap-2">
          <h2 id="connections" className="text-lg font-semibold">
            Connections
          </h2>
          <ul className="flex flex-col">
            {current.map((row) => (
              <ConnectionItem key={row.id} row={row} timezone={timezone} />
            ))}
          </ul>
        </section>
      )}

      {available.length > 0 && (
        <section aria-labelledby="available" className="flex flex-col gap-3">
          <h2 id="available" className="text-lg font-semibold">
            Available
          </h2>
          {available.map((c) => (
            <form key={c.id} action={allowConnector} className="flex flex-col gap-2">
              <input type="hidden" name="connectorId" value={c.id} />
              <span className="font-medium">{c.name}</span>
              <Scopes scopes={c.scopes} />
              {c.scopes.map((s) => (
                <input key={s.scope} type="hidden" name="scope" value={s.scope} />
              ))}
              <SubmitButton className={`self-start ${BUTTON}`}>
                Allow<span className="sr-only">: {c.name}</span>
              </SubmitButton>
            </form>
          ))}
        </section>
      )}

      {past.length > 0 && (
        <section aria-labelledby="past" className="flex flex-col gap-2">
          <h2 id="past" className="text-lg font-semibold">
            Revoked
          </h2>
          <ul className="flex flex-col gap-1">
            {past.map((row) => (
              <li key={row.id} className={MUTED}>
                {row.name}: allowed {day(row.grantedAt)}, {row.replaced ? "replaced" : "revoked"}{" "}
                {day(row.revokedAt)}
                <AgreedTo text={row.shownText} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <Link href="/settings" className={`self-start ${LINK}`}>
        Back to settings
      </Link>
    </>
  );
}
