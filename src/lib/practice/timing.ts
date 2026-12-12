import { createHash } from "node:crypto";
import { DESK_REPLY_HOURS } from "@/config/negotiation";

// How long a practice vendor takes to answer an email, in hours: worked out from the case and the turn,
// so a run replays the same. A call is answered at once.
export function replyHours(seed: string, turn: number): number {
  const n = createHash("sha256").update(`${seed}:${turn}`).digest().readUInt16BE(0);
  return DESK_REPLY_HOURS.min + (n % DESK_REPLY_HOURS.spread);
}
