import { TAX_FINDINGS_LOCK, type TaxFactKey } from "@/config/tax-facts";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import { onlyDemoBank } from "@/lib/only-demo-bank";
import { withPersonLock } from "@/lib/person-lock";
import { legacyRows, readLegacySources, type LegacySources } from "@/lib/tax-facts/legacy";
import { readRows } from "@/lib/tax-facts/load";
import { markNeedsRepair, purgeRemovedMembers, repairRecord } from "@/lib/tax-facts/repair";
import { KEYS_OF_TOLD } from "@/lib/tax-facts/told";
import { forgetTaxFacts } from "@/lib/tax-facts/write";
import { isTrialUser } from "@/lib/trial-ids";
import { todayOf } from "@/lib/today";
import { defaultTaxYear } from "@/planning/tax-pack";

// Keeping the household record in step with the older stores (tax roadmap 1.3, step T9). The older
// stores stay the source of truth for now, so every writer of one calls syncRecord after it has
// written: the record for the year the person is working on (defaultTaxYear of their own day) is
// brought in line with what the stores now say, in one transaction, and every other year is marked
// to be copied again the next time it is read. A sync that fails is never lost: it marks the record
// to be copied again, so the next read of the household puts it right (and the nightly accuracy
// run counts any household that still differs). A person who takes an answer back also has every
// row of it removed for good (forgetToldRecord): the current and the superseded, in every year.

type Options = { client?: PrismaClient; now?: Date };

const SYNC_PASSES = 3;

// Whether two readings of the stores give the same rows (what the copy is made of).
const sameCopy = (a: LegacySources, b: LegacySources) =>
  JSON.stringify(legacyRows(a)) === JSON.stringify(legacyRows(b));

// The record in line with the older stores, for the person's working year. Never throws: a sync that
// cannot be made marks the record instead.
export async function syncRecord(userId: string, options: Options = {}): Promise<void> {
  const { client = defaultClient, now = new Date() } = options;
  try {
    // A sample person and a trial person leave no trace in the record.
    if (isTrialUser(userId) || (await onlyDemoBank(userId, client))) return;
    const year = defaultTaxYear(await todayOf(userId, { client, now }));
    // Copy, then read the stores again: a store written by another request while this one was
    // reading is copied too, so the record cannot end up holding the older of two answers.
    let sources = await readLegacySources(userId, year, { client, now });
    for (let pass = 1; pass <= SYNC_PASSES; pass += 1) {
      const { facts } = await readRows(userId, year, client);
      await repairRecord(userId, year, sources, facts, { client, now, sync: true });
      const after = await readLegacySources(userId, year, { client, now });
      if (sameCopy(sources, after)) break;
      sources = after;
    }
    await markNeedsRepair(userId, { client, exceptYear: year });
  } catch (error) {
    log.error("tax household: the record was not updated", {
      error: error instanceof Error ? error.message : "unknown",
    });
    try {
      await markNeedsRepair(userId, { client });
    } catch (again) {
      // Nothing more can be done here: the nightly accuracy run counts a household that differs.
      log.error("tax household: the record could not be marked to be copied again", {
        error: again instanceof Error ? again.message : "unknown",
      });
    }
  }
}

// The person took a told fact back, or erased everything Jane remembers ("all"): the rows of what
// they said are removed for good, then the record is brought in line with the stores, which give
// back only what they still hold in their own right (the tax profile's own answers).
export async function forgetToldRecord(
  userId: string,
  what: string | "all",
  options: Options = {},
): Promise<void> {
  const keys =
    what === "all" ? [...new Set(Object.values(KEYS_OF_TOLD).flat())] : KEYS_OF_TOLD[what];
  if (!keys) return;
  const { client = defaultClient } = options;
  try {
    await forgetFromRecord(userId, what, keys, options);
  } finally {
    // What the rule engine found holds the facts it read, told ones among them: deleted last, so a
    // scan that ran while the record was being cleared cannot leave a finding behind, and whatever
    // else fails above, the findings still go (the next scan works out the rest again).
    await forgetFindings(userId, client);
  }
}

async function forgetFromRecord(
  userId: string,
  what: string,
  keys: readonly TaxFactKey[],
  options: Options,
): Promise<void> {
  const { client = defaultClient } = options;
  try {
    await forgetTaxFacts(userId, { keys }, { client });
  } catch (error) {
    log.error("tax household: the answer was not removed from the record", {
      error: error instanceof Error ? error.message : "unknown",
    });
    try {
      await markNeedsRepair(userId, { client });
    } catch {
      // As above: the nightly run counts it.
    }
    return;
  }
  await syncRecord(userId, options);
  // What said they have children leaves no row behind, not even one marked removed.
  if (what === "all" || what === "has_children") await purgeMembers(userId, options);
}

const PURGE_TRIES = 3;

// Deletes every stored finding of the person (all years): they are worked out again by the next
// scan. Tried again if it fails; if it still fails the forget fails, so it is never reported as
// done while a finding that holds the forgotten answer is left.
async function forgetFindings(userId: string, client: PrismaClient): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // Under the lock the scan's re-read-and-write holds, so the delete is never between the two.
      await withPersonLock(
        TAX_FINDINGS_LOCK,
        userId,
        () => scopedFor(userId, client).taxFindings.deleteMany({}),
        { client, wait: true },
      );
      return;
    } catch (error) {
      if (attempt >= PURGE_TRIES) throw error;
    }
  }
}

// Deletes the members that say the person had a child, then brings the record in line with the
// stores again: the purge works from a reading of the stores taken a moment earlier, so a member
// that a save made in that gap is written back by the second sync. A purge that fails is tried
// again; if it still fails the forget fails (it is not reported as done while a row is left).
async function purgeMembers(userId: string, options: Options): Promise<void> {
  const { client = defaultClient, now = new Date() } = options;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const year = defaultTaxYear(await todayOf(userId, { client, now }));
      const sources = await readLegacySources(userId, year, { client, now });
      await purgeRemovedMembers(
        userId,
        legacyRows(sources).members.map((m) => m.memberKey),
        { client },
      );
      break;
    } catch (error) {
      log.error("tax household: the removed members were not deleted", {
        error: error instanceof Error ? error.message : "unknown",
      });
      if (attempt >= PURGE_TRIES) throw error;
    }
  }
  await syncRecord(userId, options);
}
