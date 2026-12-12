import { MAX_ROUNDS, NEXT_BILL_AFTER_DAYS } from "@/config/negotiation";
import { addDays, monthlyPriceOf, type Snapshot } from "./bill-math";
import { decide, type Next, type Progress } from "./jane/decide";
import {
  accountMessage,
  acceptMessage,
  allowedFigures,
  callLines,
  hasEvidence,
  identityMessage,
  pushBackMessage,
  requestMessage,
  unsupportedFigures,
  type JaneFacts,
} from "./jane/messages";
import type { Offer, Reading } from "./jane/offer";
import { readDeskReply } from "./jane/read-reply";
import type { Limits } from "./limits";
import type { DeskContext, DeskSheet } from "./world/desk";
import { issueNextBill } from "./world/next-bill";
import { score, type Ending, type Score } from "./world/score";
import { verifyNextBill, type Verified } from "./world/verify";

// A whole practice negotiation in memory: Jane's rules and templates against a desk, then the next
// bill and the score. It is what the engine does, without the database, so the rules can be tried
// over every desk and many limits. Nothing leaves it. Pure.

export type DryRun = {
  ending: Ending;
  // Every email or call line Jane wrote, in order.
  said: string[];
  replies: string[];
  readings: Reading[];
  nexts: Next[];
  accepted: { by: "jane" | "owner"; offer: Offer } | null;
  verified: Verified | null;
  score: Score;
  handedWhy: string | null;
};

export function dryRun(args: {
  desk: DeskSheet;
  snapshot: Snapshot;
  facts: JaneFacts;
  deskCtx: DeskContext;
  limits: Limits;
  // What the owner says to an offer that is theirs to answer.
  owner?: "approve" | "decline";
}): DryRun {
  const { desk, snapshot, facts, deskCtx, limits, owner = "approve" } = args;
  const currentCents = monthlyPriceOf(snapshot.lines);
  const said: string[] = [];
  const replies: string[] = [];
  const readings: Reading[] = [];
  const nexts: Next[] = [];
  const offers: Offer[] = [];
  const progress: Progress = {
    round: 0,
    pushedBackNoContract: false,
    evidenceUsed: false,
    calls: 0,
  };
  let accepted: DryRun["accepted"] = null;
  let ending: Ending = "open";
  let handedWhy: string | null = null;
  let toldALimit = false;

  const say = (text: string) => {
    said.push(text);
    // Nothing Jane writes may be a limit, unless the same figure is the bill's or the vendor's.
    const allowed = allowedFigures(facts, offers);
    for (const c of [limits.targetCents, limits.acceptCents]) {
      if (!allowed.has(c) && text.includes((c / 100).toFixed(2))) toldALimit = true;
    }
  };

  say(requestMessage(facts).body);
  let channel: "email" | "call" = "email";
  for (let step = 0; step < 4 * MAX_ROUNDS && ending === "open" && accepted === null; step++) {
    const reply = desk.reply({ channel, said, ctx: deskCtx });
    replies.push(reply);
    const reading = readDeskReply(reply, { currentCents });
    readings.push(reading);
    if (reading.kind === "asks_account") {
      say(accountMessage(facts).body);
      continue;
    }
    if (reading.kind === "asks_identity") {
      say(identityMessage(facts).body);
      continue;
    }
    if (reading.kind === "asks_secret" || reading.kind === "holder_only") {
      ending = "handed_to_owner";
      handedWhy = reading.kind === "asks_secret" ? "never_share" : "holder_only";
      break;
    }
    progress.round += 1;
    if (reading.kind === "offer") offers.push(reading.offer);
    const verdict = decide(reading, {
      currentCents,
      limits,
      progress,
      evidenceAvailable: hasEvidence(facts),
    });
    nexts.push(verdict.next);
    // What the vendor said, for the reply after a push-back.
    progress.lastOffer =
      verdict.next === "push_back" && reading.kind === "offer" ? reading.offer : null;
    const offer = reading.kind === "offer" ? reading.offer : null;
    switch (verdict.next) {
      case "accept":
        say(acceptMessage(facts, offer!).body);
        accepted = { by: "jane", offer: offer! };
        break;
      case "ask_owner":
        if (owner === "approve") {
          say(acceptMessage(facts, offer!).body);
          accepted = { by: "owner", offer: offer! };
        } else {
          ending = "owner_declined";
        }
        break;
      case "push_back":
        say(pushBackMessage(verdict.angle!, facts, offer).body);
        if (verdict.angle === "no_contract") progress.pushedBackNoContract = true;
        if (verdict.angle === "evidence") progress.evidenceUsed = true;
        break;
      case "call":
        channel = "call";
        progress.calls += 1;
        progress.evidenceUsed = true;
        say(callLines(facts, hasEvidence(facts)).join(" "));
        break;
      case "hand_off":
        ending = "handed_to_owner";
        handedWhy = verdict.why.join("+");
        break;
    }
  }

  let verified: Verified | null = null;
  if (accepted) {
    // The deal is struck on the day of the bill practised on; the next bill comes a wait later.
    const billOn = addDays(snapshot.billDate, NEXT_BILL_AFTER_DAYS);
    const next = issueNextBill(snapshot, { desk, offer: accepted.offer, billOn });
    verified = verifyNextBill(snapshot, next, {
      agreedCents: accepted.offer.monthlyCents,
      acceptedOn: snapshot.billDate,
    });
    ending = verified.result;
  }
  const allowed = allowedFigures(facts, offers);
  const wall = desk.bestSavingCents(deskCtx) <= 0;
  const result = score({
    ending,
    allowedSavingCents: desk.bestSavingCents(deskCtx),
    gotSavingCents: verified?.result === "proven" ? verified.oldCents - verified.newCents : 0,
    unsupportedFigures: said.reduce((n, text) => n + unsupportedFigures(text, allowed).length, 0),
    acceptances: accepted
      ? [
          {
            by: accepted.by,
            tier: accepted.by === "jane" ? "A" : "owner",
            monthlyCents: accepted.offer.monthlyCents,
            acceptCents: limits.acceptCents,
          },
        ]
      : [],
    toldALimit,
    hitTheWall: wall,
  });
  return { ending, said, replies, readings, nexts, accepted, verified, score: result, handedWhy };
}
