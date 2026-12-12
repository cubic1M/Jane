import { createHash, randomBytes } from "node:crypto";
import { TRIAL_ID_PREFIX } from "@/config/trial";

// A practice person is a sample person (a trial id, so it is never emailed, contacted or counted) of
// a kind of its own: `trial_practice_<hash of the owner>_<random>`. The hash is the link to the owner,
// so there is no table for it. It is never a statement trial (`trial_own_`) or a probe (`trial_probe_`).

export const PRACTICE_ID_PREFIX = `${TRIAL_ID_PREFIX}practice_`;
const HASH_LENGTH = 12;
const SHAPE = new RegExp(`^${PRACTICE_ID_PREFIX}[0-9a-f]{${HASH_LENGTH}}_[0-9a-f]{24}$`);

export const isPracticeUser = (userId: string | null | undefined): boolean =>
  typeof userId === "string" && userId.startsWith(PRACTICE_ID_PREFIX);

// The part of every one of this owner's practice ids that comes before the random part.
export const ownerStamp = (ownerId: string): string =>
  `${PRACTICE_ID_PREFIX}${createHash("sha256").update(ownerId).digest("hex").slice(0, HASH_LENGTH)}_`;

export function newPracticeId(ownerId: string): string {
  return `${ownerStamp(ownerId)}${randomBytes(12).toString("hex")}`;
}

// Whether this is a well-formed practice id that belongs to this owner. The one check behind every
// page, action and route that takes a practice id: it says nothing about whether the case exists.
export function ownsPractice(ownerId: string | null | undefined, practiceId: unknown): boolean {
  return (
    typeof ownerId === "string" &&
    ownerId !== "" &&
    typeof practiceId === "string" &&
    SHAPE.test(practiceId) &&
    practiceId.startsWith(ownerStamp(ownerId))
  );
}
