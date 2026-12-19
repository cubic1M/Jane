import { GATE_ONE, type GateOneConfig } from "@/config/gate-one";
import { JANE_CASH_FROM } from "@/config/jane-cash";
import { PLAID_TRIAL_ITEM_LIMIT } from "@/config/plaid-items";
import { ACTIVITY_EVENTS } from "@/config/retention";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { DAY_MS, isoDay } from "@/lib/dates";
import { db as defaultClient } from "@/lib/db";
import { itemSlotUse } from "@/lib/plaid/item-count";
import { type SystemDb, systemDb } from "@/lib/system-db";
import {
  gateOneDays,
  gateOneLeftOut,
  gateOneMet,
  gateOnePasses,
  type GateOneCounts,
  type GateOneInput,
  type GateOneMet,
  type GateOnePass,
  type WaitlistFrom,
} from "./gate-one";

// Gate 1's six numbers worked out by Postgres, for /admin/metrics: the same as computeGateOne
// (src/lib/gate-one.ts), the readable definition, without loading every row.
// gate-one.integration.test.ts checks the two agree on one snapshot of the database.

const WHY = "Gate 1's numbers count across people, for the founders' admin page";

type Client = Pick<SystemDb, "$queryRaw" | "__system">;

const DAY_SECONDS = 24 * 60 * 60;
const days = (n: number) => Prisma.sql`make_interval(secs => ${n * DAY_SECONDS})`;
const n = (value: bigint | number | null) => Number(value ?? 0);

type Row = {
  tenth_at: Date | null;
  linked: bigint;
  plaid: bigint;
  uploaders: bigint;
  approve_cohort: bigint;
  approved: bigint;
  yes: bigint;
  did_it_themselves: bigint;
  practice: bigint;
  ai_proposals: bigint;
  active_cohort: bigint;
  active: bigint;
  click_only: bigint;
  joined: bigint;
  joined_from: Record<string, number> | null;
  paid: bigint;
};

export async function computeGateOneSql(
  client: Client,
  input: GateOneInput,
): Promise<GateOneCounts> {
  const { start, asOf, leftOut, config } = input;
  const approveDays = days(config.approveWithinDays);
  const activeFrom = days(config.activeFromDay);
  const activeTo = days(config.activeToDay);
  const appEvents = ACTIVITY_EVENTS.filter((name) => name !== "digest_clicked");
  const places = [...JANE_CASH_FROM];

  // In order: the moment Plaid's ten trial links were used (the tenth real bank link ever, not the
  // demo bank's, the team's included, as Plaid counts them; the audit log keeps item_linked); what
  // dates a person (a real bank link, or a statement upload, not a positions file, once the ten are
  // used); #2's answers, the person's own and not undone, their own saving states, and approvals
  // of practice sweep moves and AI proposals (each marked on the move's plan, where step 309 records
  // who proposed it, or on the approval itself); #3's app use and digest clicks through (not the
  // email-open pixel); #4's joins, with the place on each person's first join audit row; #5.
  const [row] = await client.$queryRaw<Row[]>`
    WITH
    tenth AS (
      SELECT created_at AS at FROM audit_log
      WHERE event = 'item_linked' AND COALESCE(metadata->>'demo', '') <> 'true'
        AND created_at <= ${asOf}
        AND NOT starts_with(COALESCE(actor_id, ''), ${TRIAL_ID_PREFIX})
      ORDER BY created_at
      OFFSET ${PLAID_TRIAL_ITEM_LIMIT - 1}::int LIMIT 1
    ),
    counting AS (
      SELECT user_id, created_at AS at, name = 'link_succeeded' AS plaid FROM analytics_events
      WHERE user_id IS NOT NULL AND created_at <= ${asOf}
        AND NOT starts_with(user_id, ${TRIAL_ID_PREFIX}) AND user_id <> ALL(${leftOut}::text[])
        AND (
          (name = 'link_succeeded' AND COALESCE(properties->>'demo', '') <> 'true')
          OR (name = 'upload_succeeded'
            AND NOT starts_with(COALESCE(properties->>'format', ''), 'positions_')
            AND created_at >= (SELECT at FROM tenth))
        )
    ),
    linked AS (
      SELECT user_id, MIN(at) AS linked_at, bool_or(plaid) AS plaid FROM counting
      GROUP BY user_id HAVING MIN(at) >= ${start}
    ),
    answers AS (
      SELECT a.actor_id AS user_id, a.created_at AS at, a.metadata->>'choice' AS choice
      FROM audit_log a
      WHERE a.event = 'decision_made' AND a.actor_type::text = 'user' AND a.actor_id IS NOT NULL
        AND a.created_at <= ${asOf}
        AND COALESCE(a.metadata->>'source', '') NOT IN ('rule', 'auto')
        AND NOT EXISTS (
          SELECT 1 FROM audit_log u
          WHERE u.event = 'decision_undone' AND u.created_at <= ${asOf}
            AND u.metadata->>'decision_id' = a.metadata->>'decision_id'
        )
    ),
    own_states AS (
      SELECT actor_id AS user_id, created_at AS at FROM audit_log
      WHERE event = 'saving_state_changed' AND actor_type::text = 'user' AND actor_id IS NOT NULL
        AND created_at <= ${asOf} AND metadata->>'to' IN ('said_yes', 'done')
    ),
    planned AS (
      SELECT metadata->>'action' AS action,
        bool_or(COALESCE(metadata->>'practice', '') = 'true') AS practice,
        bool_or(COALESCE(metadata->>'grant_id', '') <> '') AS by_ai
      FROM audit_log
      WHERE event = 'connector_action_planned' AND created_at <= ${asOf}
        AND metadata->>'action' IS NOT NULL
      GROUP BY 1
    ),
    approvals AS (
      SELECT user_id, at, practice, NOT practice AND by_ai AND own AS ai FROM (
        SELECT a.target_id AS user_id, a.created_at AS at,
          COALESCE(a.metadata->>'practice', '') = 'true' OR COALESCE(p.practice, false) AS practice,
          COALESCE(p.by_ai, false) AS by_ai,
          a.actor_type::text = 'user' AND COALESCE(a.actor_id = a.target_id, false) AS own
        FROM audit_log a
        LEFT JOIN planned p ON p.action = a.metadata->>'action'
        WHERE a.event = 'connector_action_approved' AND a.target_type = 'user'
          AND a.target_id IS NOT NULL AND a.created_at <= ${asOf}
          AND NOT EXISTS (
            SELECT 1 FROM audit_log c
            WHERE c.event = 'connector_action_cancelled' AND c.created_at <= ${asOf}
              AND c.metadata->>'action' = a.metadata->>'action'
          )
      ) marked
    ),
    approve AS (
      SELECT l.user_id,
        EXISTS (SELECT 1 FROM answers x WHERE x.user_id = l.user_id AND x.choice = 'yes'
          AND x.at >= l.linked_at AND x.at <= l.linked_at + ${approveDays}) AS yes,
        EXISTS (SELECT 1 FROM answers x WHERE x.user_id = l.user_id AND x.choice = 'diy'
          AND x.at >= l.linked_at AND x.at <= l.linked_at + ${approveDays})
        OR EXISTS (SELECT 1 FROM own_states x WHERE x.user_id = l.user_id
          AND x.at >= l.linked_at AND x.at <= l.linked_at + ${approveDays}) AS did_it_themselves,
        EXISTS (SELECT 1 FROM approvals x WHERE x.user_id = l.user_id AND x.practice
          AND x.at >= l.linked_at AND x.at <= l.linked_at + ${approveDays}) AS practice,
        EXISTS (SELECT 1 FROM approvals x WHERE x.user_id = l.user_id AND x.ai
          AND x.at >= l.linked_at AND x.at <= l.linked_at + ${approveDays}) AS ai
      FROM linked l
      WHERE l.linked_at + ${approveDays} <= ${asOf}
    ),
    app AS (
      SELECT user_id, created_at AS at FROM activity_events
      WHERE kind = 'page_view' AND user_id IS NOT NULL
      UNION ALL
      SELECT user_id, created_at AS at FROM analytics_events
      WHERE user_id IS NOT NULL AND name = ANY(${appEvents}::text[])
        AND COALESCE(properties->>'source', '') NOT IN ('rule', 'auto')
        AND COALESCE(properties->>'grant_id', '') = ''
    ),
    clicks AS (
      SELECT user_id, opened_at AS at FROM digests WHERE opened_at IS NOT NULL
      UNION ALL
      SELECT user_id, created_at AS at FROM analytics_events
      WHERE user_id IS NOT NULL AND name = 'digest_clicked'
        AND COALESCE(properties->>'source', '') NOT IN ('rule', 'auto')
        AND COALESCE(properties->>'grant_id', '') = ''
    ),
    active AS (
      SELECT l.user_id,
        EXISTS (SELECT 1 FROM app x WHERE x.user_id = l.user_id
          AND x.at >= l.linked_at + ${activeFrom} AND x.at <= l.linked_at + ${activeTo}) AS opened,
        EXISTS (SELECT 1 FROM clicks x WHERE x.user_id = l.user_id
          AND x.at >= l.linked_at + ${activeFrom} AND x.at <= l.linked_at + ${activeTo}) AS clicked
      FROM linked l
      WHERE l.linked_at + ${activeTo} <= ${asOf}
    ),
    waitlist AS (
      SELECT l.user_id,
        (SELECT a.metadata->>'from' FROM audit_log a
          WHERE a.event = 'jane_cash_waitlist_joined' AND a.actor_type::text = 'user'
            AND a.actor_id = l.user_id AND a.created_at <= ${asOf}
          ORDER BY a.created_at, a.id COLLATE "C" LIMIT 1) AS place
      FROM linked l
      WHERE EXISTS (SELECT 1 FROM jane_cash_waitlist w
        WHERE w.user_id = l.user_id AND w.joined_at <= ${asOf})
    )
    SELECT
      (SELECT at FROM tenth) AS tenth_at,
      (SELECT COUNT(*) FROM linked) AS linked,
      (SELECT COUNT(*) FROM linked WHERE plaid) AS plaid,
      (SELECT COUNT(DISTINCT user_id) FROM analytics_events
        WHERE user_id IS NOT NULL AND name = 'upload_succeeded'
          AND NOT starts_with(COALESCE(properties->>'format', ''), 'positions_')
          AND created_at >= ${start} AND created_at <= ${asOf}
          AND NOT starts_with(user_id, ${TRIAL_ID_PREFIX})
          AND user_id <> ALL(${leftOut}::text[])) AS uploaders,
      (SELECT COUNT(*) FROM approve) AS approve_cohort,
      (SELECT COUNT(*) FROM approve WHERE yes
        OR (${config.practiceSweepYesesCount}::boolean AND practice)
        OR (${config.aiProposalApprovalsCount}::boolean AND ai)) AS approved,
      (SELECT COUNT(*) FROM approve WHERE yes) AS yes,
      (SELECT COUNT(*) FROM approve WHERE did_it_themselves) AS did_it_themselves,
      (SELECT COUNT(*) FROM approve WHERE practice) AS practice,
      (SELECT COUNT(*) FROM approve WHERE ai) AS ai_proposals,
      (SELECT COUNT(*) FROM active) AS active_cohort,
      (SELECT COUNT(*) FROM active WHERE opened OR clicked) AS active,
      (SELECT COUNT(*) FROM active WHERE clicked AND NOT opened) AS click_only,
      (SELECT COUNT(*) FROM waitlist) AS joined,
      (SELECT json_object_agg(place, people) FROM (
        SELECT CASE WHEN place = ANY(${places}::text[]) THEN place ELSE 'unknown' END AS place,
          COUNT(*) AS people
        FROM waitlist GROUP BY 1
      ) by_place) AS joined_from,
      (SELECT COUNT(*) FROM linked l WHERE EXISTS (
        SELECT 1 FROM membership_intents m
        WHERE m.user_id = l.user_id AND m.kind::text = 'paid' AND m.created_at <= ${asOf}
      )) AS paid`;

  // #6: the founders' latest entry, asked by the last day that counts and saved by the last moment.
  const [entry] = await client.$queryRaw<{ asked: number; said_yes: number; asked_on: string }[]>`
    SELECT asked, said_yes, to_char(asked_on, 'YYYY-MM-DD') AS asked_on
    FROM gate_one_ai_answers
    WHERE asked_on <= ${input.lastAskedDay}::date AND entered_at <= ${input.lastEnteredAt}
    ORDER BY entered_at DESC, id COLLATE "C" DESC
    LIMIT 1`;

  const from = Object.fromEntries(
    [...places, "unknown"].map((place) => [place, n(row.joined_from?.[place] ?? 0)]),
  ) as Record<WaitlistFrom, number>;
  return {
    linked: {
      people: n(row.linked),
      plaid: n(row.plaid),
      uploadOnly: n(row.linked) - n(row.plaid),
      uploaders: n(row.uploaders),
      tenthPlaidLinkAt: row.tenth_at,
    },
    approved: {
      cohort: n(row.approve_cohort),
      approved: n(row.approved),
      yes: n(row.yes),
      didItThemselves: n(row.did_it_themselves),
      practice: n(row.practice),
      aiProposals: n(row.ai_proposals),
    },
    active: { cohort: n(row.active_cohort), active: n(row.active), clickOnly: n(row.click_only) },
    waitlist: { linked: n(row.linked), joined: n(row.joined), from },
    members: { linked: n(row.linked), paid: n(row.paid) },
    ownAi: entry ? { asked: entry.asked, saidYes: entry.said_yes, askedOn: entry.asked_on } : null,
  };
}

export type GateOneView =
  | { kind: "unset" }
  | { kind: "invalid" }
  | {
      kind: "set";
      startDay: string;
      gateDay: string;
      // The last moment counted. `final`: the gate day has come, so this is the verdict.
      asOf: Date;
      final: boolean;
      started: boolean;
      counts: GateOneCounts;
      met: GateOneMet;
      pass: GateOnePass;
      // Plaid's own counter of bank connections ever made, beside #1.
      slots: { used: number; limit: number };
    };

// The block on /admin/metrics. Writes nothing: the page's view is audited once, by loadMetrics
// (admin_viewed_metrics). With either day unset it reads nothing either.
export async function loadGateOne({
  client = defaultClient,
  now = new Date(),
  config = GATE_ONE,
}: { client?: PrismaClient; now?: Date; config?: GateOneConfig } = {}): Promise<GateOneView> {
  const span = gateOneDays(config);
  if (span.kind !== "set") return span;
  const final = now.getTime() >= span.gate.getTime();
  const asOf = final ? new Date(span.gate.getTime() - 1) : now;
  // The gate day's last moment: #6 takes entries saved by then, so the verdict stays as it was once
  // the gate day is over.
  const gateDayEnd = span.gate.getTime() + DAY_MS - 1;
  const [leftOut, slots] = await Promise.all([gateOneLeftOut({ client }), itemSlotUse({ client })]);
  const counts = await computeGateOneSql(systemDb(WHY, client), {
    start: span.start,
    asOf,
    // UTC's day: an admin page's days are UTC days, as the config says.
    lastAskedDay: final ? span.gateDay : isoDay(asOf),
    lastEnteredAt: new Date(Math.min(now.getTime(), gateDayEnd)),
    leftOut,
    config,
  });
  const met = gateOneMet(counts, config);
  return {
    kind: "set",
    startDay: span.startDay,
    gateDay: span.gateDay,
    asOf,
    final,
    started: now.getTime() >= span.start.getTime(),
    counts,
    met,
    pass: gateOnePasses(met, config),
    slots: { used: slots.used, limit: slots.limit },
  };
}
