import { CONCIERGE_ACTIONS } from "@/config/concierge";
import {
  GRANT_CONNECTOR_ID,
  HUMAN_REVIEW_READY,
  REAL_CONNECTORS,
  REAL_TRADING,
  type ConnectorCapability,
} from "@/config/connectors";
import { adaptersKilled, killed } from "@/config/kill-switches";
import { REAL_MONEY_MOVEMENT } from "@/config/money-movement";
import * as realMoney from "@/config/real-money";
import { isStatementTrialUser, isTrialUser } from "@/lib/trial-ids";
import { gated } from "./gate";
import type { Connector } from "./types";

// Every adapter Jane knows, and whether one may be used for a person right now (docs/connectors.md).
// Each is wrapped by the gate, so its acting methods need the pipeline's grant. Reverses part of
// Lean cut 8 (#2473) by the founders' decision of 2026-12-18, cut to the account's adapters.

type Env = Record<string, string | undefined>;

// The core's own switch (spec step 309): a code constant, never an env var, on only where it says,
// production or local (NODE_ENV tells them apart, as src/lib/advice-mode.ts does). By step 308's
// rule a switch a later step needs goes in its locked file (src/config/real-money.ts), added by
// Cameron, so it is read from there by name: until he adds it, it isn't there and the core is off
// everywhere. Its shape, with the spec's example values (his to set):
// PERMISSION_CORE = { production: false, local: true } as const. Anything else reads as off.
type CoreSwitch = { production: boolean; local: boolean };

function coreSwitch(): CoreSwitch | null {
  const value: unknown = Reflect.get(realMoney, "PERMISSION_CORE");
  if (typeof value !== "object" || value === null) return null;
  const { production, local } = value as Partial<CoreSwitch>;
  return typeof production === "boolean" && typeof local === "boolean"
    ? { production, local }
    : null;
}

export function coreOn(env: Env = process.env): boolean {
  const core = coreSwitch();
  if (!core) return false;
  return env.NODE_ENV === "production" ? core.production : core.local;
}

const REACHES = ["none", "sandbox", "real"] as const;

// Problems with an adapter's own definition: a test runs this over every registered one.
export function definitionProblems(connector: Connector): string[] {
  const problems: string[] = [];
  const has = (capability: ConnectorCapability) => connector.capabilities.includes(capability);
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(connector.id)) problems.push("id must be snake_case");
  if (connector.id === GRANT_CONNECTOR_ID) problems.push("that id is kept for AI grants");
  if (!(REACHES as readonly string[]).includes(connector.reach)) {
    problems.push("reach must be none, sandbox or real");
  }
  if (connector.reach === "none" && (connector.keys?.length ?? 0) > 0) {
    problems.push("a twin calls nobody, so it has no keys");
  }
  if (Boolean(connector.act) !== has("act"))
    problems.push("act and the act capability go together");
  if (Boolean(connector.prefill) !== has("prefill")) {
    problems.push("prefill and the prefill capability go together");
  }
  if (has("act") && !connector.prefill) problems.push("acting needs prefilled steps first");
  if (connector.cancel && !connector.act) problems.push("cancel without act");
  if (connector.scopes.length === 0) problems.push("needs at least one consent scope");
  return problems;
}

export function buildRegistry(connectors: readonly Connector[]): ReadonlyMap<string, Connector> {
  const registry = new Map<string, Connector>();
  for (const connector of connectors) {
    const problems = definitionProblems(connector);
    if (problems.length) throw new Error(`Connector ${connector.id}: ${problems.join("; ")}`);
    if (registry.has(connector.id))
      throw new Error(`Connector ${connector.id} is registered twice`);
    registry.set(connector.id, gated(connector));
  }
  return registry;
}

// The registered adapters. None yet, and no real one: Alpaca's sandbox adapters (step 302,
// ./alpaca/connector.ts) aren't registered, so tests and a founder's sandbox run hand them in
// (useConnectorsForTests); the practice twin comes in step 300. The tests' twins live in
// ./__fixtures__/.
const CONNECTORS: readonly Connector[] = [];

let registry: ReadonlyMap<string, Connector> = buildRegistry(CONNECTORS);

export const connectorById = (id: string): Connector | null => registry.get(id) ?? null;
export const allConnectors = (): Connector[] => [...registry.values()];

// Tests swap the list for fixtures (src/lib/connectors/__fixtures__/), and put it back after.
export function useConnectorsForTests(connectors: readonly Connector[] | null): void {
  registry = buildRegistry(connectors ?? CONNECTORS);
}

export type Unavailable =
  // The core's own switch is off here.
  | "off"
  // KILL_CONNECTORS, or this adapter's id in CONNECTORS_KILLED.
  | "killed"
  // A trial person: only a twin that calls nobody, and only on sample data.
  | "trial"
  // A twin or a sandbox adapter is only for sample data, a real adapter only for real data.
  | "sandbox_for_samples"
  | "real_for_real"
  // A real adapter not listed in REAL_CONNECTORS.
  | "switched_off"
  // Jane doesn't act on real accounts (CONCIERGE_ACTIONS.realAccounts).
  | "no_real_actions"
  // A real adapter that moves money, before REAL_MONEY_MOVEMENT.
  | "no_real_money"
  // A real adapter that places orders, before REAL_TRADING.
  | "no_real_trading"
  // A personalized investment or tax recommendation for a real person, an AI's proposed buy
  // included, before HUMAN_REVIEW_READY.
  | "needs_review";

// proposedByAi: the move came from an AI's grant, not the person.
export type Who = { userId: string; sampleData: boolean; proposedByAi?: boolean };

// Who the person is against what the adapter reaches, or null when it's theirs to reach. No switch
// is read here, so none can change it, and the trial check comes first: a Try Jane visitor gets a
// twin that calls nobody, on sample data, and nothing else; someone trying Jane with their own
// statement is real data in a trial person, so not even a twin. Then a twin or a sandbox is for
// sample data only, and a real adapter for real data only. At b4adeb942 the sandbox check came
// before the trial check, which was harmless only while the sandbox adapters called nobody. The
// gate holds the trial rule once more, behind this (trialCantReach in ./gate.ts).
function wrongPerson(
  connector: Pick<Connector, "reach">,
  who: Pick<Who, "userId" | "sampleData">,
): "trial" | "sandbox_for_samples" | "real_for_real" | null {
  if (isTrialUser(who.userId)) {
    const twin = connector.reach === "none" && who.sampleData && !isStatementTrialUser(who.userId);
    return twin ? null : "trial";
  }
  if (connector.reach !== "real") return who.sampleData ? null : "sandbox_for_samples";
  return who.sampleData ? "real_for_real" : null;
}

// Why this adapter can't be used for this person now, or null when it can. Pure: the caller works
// out whether their data is sample data (onSampleDataOnly).
export function whyUnavailable(
  connector: Pick<Connector, "id" | "reach" | "movesMoney" | "trades" | "recommends">,
  who: Who,
  env: Env = process.env,
): Unavailable | null {
  // Who the person is, before any switch: the trial check first (wrongPerson).
  const wrong = wrongPerson(connector, who);
  if (wrong) return wrong;
  if (!coreOn(env)) return "off";
  if (killed("connectors") || adaptersKilled(env).has(connector.id)) return "killed";
  // A twin or a sandbox, on sample data: nothing real, so no real-money lock stands in front.
  if (connector.reach !== "real") return null;
  if (!REAL_CONNECTORS.includes(connector.id)) return "switched_off";
  if (!CONCIERGE_ACTIONS.realAccounts) return "no_real_actions";
  if (connector.movesMoney && !REAL_MONEY_MOVEMENT) return "no_real_money";
  if (connector.trades && !REAL_TRADING) return "no_real_trading";
  // Here, so the connections page, consent and the pipeline all hold it back alike.
  const recommends =
    Boolean(connector.recommends) || (who.proposedByAi === true && connector.trades === true);
  return recommends && !HUMAN_REVIEW_READY ? "needs_review" : null;
}

// The real-money locks again, just before acting: only a real adapter, only once its kind of move
// is on in code. A twin's or a sandbox's "transfer" moves nothing.
export function realMoneyLock(
  connector: Pick<Connector, "reach" | "movesMoney" | "trades">,
): "no_real_money" | "no_real_trading" | null {
  if (connector.reach !== "real") return null;
  if (connector.movesMoney && !REAL_MONEY_MOVEMENT) return "no_real_money";
  if (connector.trades && !REAL_TRADING) return "no_real_trading";
  return null;
}
