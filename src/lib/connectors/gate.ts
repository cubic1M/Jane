import { AsyncLocalStorage } from "node:async_hooks";
import { isTrialUser } from "@/lib/trial-ids";
import { ACTING_METHODS, type ActContext, type Connector } from "./types";

// What makes the pipeline's checks impossible to skip (ported from the controller drafts' permission
// gate, #1190): an adapter's acting methods work only inside a grant that names the person, the move
// and the adapter and, for a move an AI proposed, that AI's grant. Only the pipeline (./pipeline.ts)
// hands one out, after checking the grant is live; registry.test.ts and callers.test.ts hold it to
// that. The registry wraps every adapter with `gated`, and a partner's own client (opening an
// account, linking a bank, releasing or cancelling a transfer, enrolling in the sweep, placing or
// cancelling an order) is wrapped with `gatedPartner`, where every method needs the grant but the
// reads it names, so code holding either can't act around it.
// Code holding the partner's client itself still could: a partner makes its client and wraps it in
// one expression, and exports only the wrapped one (step 302).
// Reverses part of Lean cut 8 (#2473) by the founders' decision of 2026-12-18.

export type Grant = {
  connectorId: string;
  actionId: string;
  userId: string;
  // The AI grant the move was proposed under (connector_consents.id), or null for the person's own.
  aiGrantId: string | null;
};

const grants = new AsyncLocalStorage<Grant>();

export class NoGrant extends Error {
  constructor(connectorId: string, why = "outside the permission core's pipeline") {
    super(`${connectorId} tried to act ${why}.`);
    this.name = "NoGrant";
  }
}

// Only ./pipeline.ts calls this (registry.test.ts and callers.test.ts hold it to that).
export const withGrant = <T>(grant: Grant, run: () => Promise<T>): Promise<T> =>
  grants.run(grant, run);

// A trial person never reaches an adapter that calls anybody: only a twin (reach "none"). Their id
// never changes, so this holds for good and whatever the switches say. whyUnavailable
// (./registry.ts) asks it first at plan, yes and run; the lock asks it once more, so no grant, and
// no mistake in the checks before it, opens a company's sandbox to a trial person.
export const trialCantReach = (reach: Connector["reach"], userId: string): boolean =>
  reach !== "none" && isTrialUser(userId);

const FOR_A_TRIAL = "for a trial person";

function requireGrant(connectorId: string, context: Partial<ActContext>): void {
  const grant = grants.getStore();
  if (
    grant?.connectorId !== connectorId ||
    grant.actionId !== context.actionId ||
    grant.userId !== context.userId ||
    grant.aiGrantId !== (context.aiGrantId ?? null)
  ) {
    throw new NoGrant(connectorId);
  }
}

// The adapter with its acting methods checking for a grant that names it, the move, the person and
// the AI grant in the context they're given, and never acting for a trial person unless it's a twin.
export function gated(connector: Connector): Connector {
  const wrapped: Connector = { ...connector };
  for (const method of ACTING_METHODS) {
    const original = connector[method];
    if (!original) continue;
    // Async, so a refusal is a rejected promise like any failure to act.
    const guarded = async (first: never, context: ActContext) => {
      requireGrant(connector.id, context);
      if (trialCantReach(connector.reach, context.userId)) {
        throw new NoGrant(connector.id, FOR_A_TRIAL);
      }
      return (original as unknown as (a: never, c: ActContext) => unknown)(first, context);
    };
    Object.assign(wrapped, { [method]: guarded });
  }
  return Object.freeze(wrapped);
}

// The move a partner's acting method runs for, from the grant around it: the person, the move's id
// (for the partner's idempotency key) and the AI grant. Refuses outside a grant naming the partner,
// and for a trial person: a partner's own client calls a company.
export function grantedMove(partnerId: string): Grant {
  const grant = grants.getStore();
  if (grant?.connectorId !== partnerId) throw new NoGrant(partnerId);
  if (isTrialUser(grant.userId)) throw new NoGrant(partnerId, FOR_A_TRIAL);
  return grant;
}

type Method = (...args: never[]) => unknown;
type AnyMethod = (...args: unknown[]) => unknown;

// What the language calls on an object for itself: awaiting it (then), printing it (toJSON,
// toString), reading it as a number (valueOf). With anything under a symbol (iterating, inspecting,
// disposing) these are never on the wrapper. Guarded, each would be refused wherever the wrapper
// was logged or awaited, as a rejected promise nobody is waiting for; handed through, each would
// run the client's code with no grant.
const CALLED_BY_THE_LANGUAGE = ["then", "toJSON", "toString", "valueOf"] as const;
type LeftOff = symbol | (typeof CALLED_BY_THE_LANGUAGE)[number];
const LEFT_OFF: ReadonlySet<string> = new Set(["constructor", ...CALLED_BY_THE_LANGUAGE]);

// The names of a client's methods that the wrapper carries.
type MethodName<T> = Exclude<
  { [K in keyof T]: T[K] extends Method ? K : never }[keyof T] & string,
  LeftOff
>;

// A partner's client as code outside the lock holds it: its methods and nothing else. A read named
// when it was wrapped is the partner's own; every other method answers with a promise, and is
// refused outside a grant.
export type GatedPartner<T, Reads extends keyof T = never> = {
  readonly [K in keyof T as T[K] extends Method ? Exclude<K, LeftOff> : never]: K extends Reads
    ? T[K]
    : T[K] extends (...args: infer A) => infer Result
      ? (...args: A) => Promise<Awaited<Result>>
      : never;
};

// Every method a partner's client has, its own and its class's, by name: not Object's, not the
// class itself (which would make another, unguarded client) and none the language calls for itself
// (LEFT_OFF). A field or a getter isn't one, and is told from its description, never by running it.
function methodsOf(partner: object): Map<string, AnyMethod> {
  const methods = new Map<string, AnyMethod>();
  const seen = new Set<string>();
  for (
    let from: object | null = partner;
    from !== null && from !== Object.prototype;
    from = Object.getPrototypeOf(from) as object | null
  ) {
    for (const name of Reflect.ownKeys(from)) {
      if (typeof name === "symbol" || LEFT_OFF.has(name)) continue;
      // The nearest one is the client's: a field over a class's method hides it.
      if (seen.has(name)) continue;
      seen.add(name);
      const value: unknown = Object.getOwnPropertyDescriptor(from, name)?.value;
      if (typeof value === "function") methods.set(name, value as AnyMethod);
    }
  }
  return methods;
}

// A partner's own client behind the lock, deny by default: every method it has, its own and its
// class's, works only inside a grant naming the partner and never for a trial person
// (grantedMove), whatever it is called. A method added later, the client's own request method and
// one nobody thought of as acting are all shut until someone names them. Only the reads named
// here (`{ reads: [...] }`) answer with no grant, as the partner's own do: the lock doesn't know
// who a read is for, so whoever calls one holds the trial rule. Nothing else of the client is on
// the wrapper: not a field (a key it holds), not a getter, not a namespace of further methods
// (client.orders.create) and nothing the language calls for itself (LEFT_OFF), so a partner gives
// its client one method of its own, by name, for each thing it does. A plain object of its own:
// the client isn't behind it as a prototype, so nothing reached from the wrapper is the unguarded
// method. Never for the simulated seams (standInPartner, simulatedBrokerage), which many callers
// use with no grant and which reach nobody.
export function gatedPartner<T extends object, Reads extends MethodName<T> = never>(
  partnerId: string,
  partner: T,
  { reads }: { reads: readonly Reads[] },
): GatedPartner<T, Reads> {
  // The reads by that name, never a bare list of names: a list of the acting methods, handed in by
  // someone who read "wrap the acting methods", would open every one of them. An array has no
  // `reads`, so it is refused here, as it is by the compiler.
  if (!Array.isArray(reads as unknown)) {
    throw new Error(`${partnerId}: name the reads, as { reads: [...] }`);
  }
  const methods = methodsOf(partner);
  for (const name of reads) {
    if (!methods.has(name)) throw new Error(`${partnerId}.${name} isn't a method on the wrapper`);
  }
  const wrapped = {};
  for (const [name, method] of methods) {
    const value = (reads as readonly string[]).includes(name)
      ? // A read: the partner's own, with its own fields, private ones included.
        method.bind(partner)
      : // Async, so a refusal is a rejected promise like any failure to act.
        async (...args: unknown[]) => {
          grantedMove(partnerId);
          return method.apply(partner, args);
        };
    Object.defineProperty(wrapped, name, { value, enumerable: true });
  }
  return Object.freeze(wrapped) as GatedPartner<T, Reads>;
}
