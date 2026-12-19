import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { fakePartner } from "./__fixtures__/connectors";
import { NoGrant, gatedPartner, grantedMove, withGrant } from "./gate";

// The grant lock covers a partner's own client too (spec step 309, item 2): opening an account,
// linking a bank, releasing or cancelling a transfer, enrolling in the sweep, placing or cancelling
// an order. Deny by default: every method the client has works only inside a grant naming that
// partner, and takes the move's id from it for its idempotency key. Only a read the partner names
// needs no grant, and nothing but the client's methods, by name, is on the wrapper.

const ACTING = [
  "openAccount",
  "linkBank",
  "releaseTransfer",
  "cancelTransfer",
  "enrollSweep",
  "placeOrder",
  "cancelOrder",
] as const;

const grant = (connectorId: string, actionId = "act_1") => ({
  connectorId,
  actionId,
  userId: "user_1",
  aiGrantId: null,
});

describe("a partner's acting methods", () => {
  it.each(ACTING)(
    "%s is refused outside a grant, and inside one for another partner",
    async (name) => {
      const { partner, sent } = fakePartner();
      await expect(partner[name]()).rejects.toThrow(NoGrant);
      await expect(withGrant(grant("fake_transfers"), () => partner[name]())).rejects.toThrow(
        NoGrant,
      );
      expect(sent).toEqual([]);
    },
  );

  it.each(ACTING)("%s runs inside a grant naming the partner, keyed by the move", async (name) => {
    const { partner, sent } = fakePartner();
    await expect(withGrant(grant("fake_partner", "act_9"), () => partner[name]())).resolves.toEqual(
      { ref: `${name}_act_9` },
    );
    expect(sent).toEqual([{ method: name, idempotencyKey: "jane_act_9" }]);
  });

  // A partner's own client calls a company, and a trial person never contacts one: the lock stays
  // shut for a trial person's move whatever grant is open (trialCantReach in ./gate.ts).
  it.each(ACTING)(
    "%s is refused for a trial person, inside a grant naming the partner",
    async (name) => {
      const { partner, sent } = fakePartner();
      const trial = { ...grant("fake_partner"), userId: "trial_abc" };
      await expect(withGrant(trial, () => partner[name]())).rejects.toThrow(NoGrant);
      const ownStatement = { ...grant("fake_partner"), userId: "trial_own_abc" };
      await expect(withGrant(ownStatement, () => partner[name]())).rejects.toThrow(NoGrant);
      expect(sent).toEqual([]);
    },
  );

  it("leaves a read it names alone: it needs no grant", async () => {
    const { partner } = fakePartner();
    await expect(partner.accountStatus()).resolves.toBe("ACTIVE");
  });

  it("can't be changed back to the ungated method", () => {
    const { partner } = fakePartner();
    expect(Object.isFrozen(partner)).toBe(true);
    expect(() => Object.assign(partner, { openAccount: async () => "sneaked" })).toThrow();
  });

  it("guards a class's own methods and the ones it inherits, but the read it names", async () => {
    class Client {
      readonly name = "Fake";
      async place() {
        return grantedMove("fake_class").actionId;
      }
      async status() {
        return `${this.name} ok`;
      }
    }
    class Later extends Client {
      async amend() {
        return `amended ${grantedMove("fake_class").actionId}`;
      }
    }
    const partner = gatedPartner("fake_class", new Later(), { reads: ["status"] });
    await expect(partner.status()).resolves.toBe("Fake ok");
    await expect(partner.place()).rejects.toThrow(NoGrant);
    await expect(partner.amend()).rejects.toThrow(NoGrant);
    const inside = grant("fake_class", "act_3");
    await expect(withGrant(inside, () => partner.place())).resolves.toBe("act_3");
    await expect(withGrant(inside, () => partner.amend())).resolves.toBe("amended act_3");
  });

  // The fixture's methods each ask for the grant themselves (for their idempotency key). These don't:
  // the wrapper is all that stands between the caller and the partner, as with a client that takes
  // its key as an argument.
  describe("that don't check for a grant themselves", () => {
    function plainPartner() {
      const sent: string[] = [];
      const send =
        (name: string) =>
        async (what = "") => {
          sent.push(`${name}:${what}`);
          return `${name} sent`;
        };
      const client = {
        ...(Object.fromEntries(ACTING.map((name) => [name, send(name)])) as Record<
          (typeof ACTING)[number],
          (what?: string) => Promise<string>
        >),
        async accountStatus() {
          return "ACTIVE";
        },
      };
      return { partner: gatedPartner("plain_partner", client, { reads: ["accountStatus"] }), sent };
    }

    it.each(ACTING)(
      "%s is refused by the wrapper alone: no grant, another partner's, a trial person's",
      async (name) => {
        const { partner, sent } = plainPartner();
        await expect(partner[name]("x")).rejects.toThrow(NoGrant);
        await expect(withGrant(grant("fake_partner"), () => partner[name]("x"))).rejects.toThrow(
          NoGrant,
        );
        for (const userId of ["trial_abc", "trial_own_abc"]) {
          await expect(
            withGrant({ ...grant("plain_partner"), userId }, () => partner[name]("x")),
          ).rejects.toThrow(NoGrant);
        }
        expect(sent).toEqual([]);
        await expect(withGrant(grant("plain_partner"), () => partner[name]("x"))).resolves.toBe(
          `${name} sent`,
        );
        expect(sent).toEqual([`${name}:x`]);
      },
    );

    it("keeps nothing of the client behind the wrapper: not as its prototype, not as its class", async () => {
      const { partner, sent } = plainPartner();
      // A plain object of its own.
      expect(Object.getPrototypeOf(partner)).toBe(Object.prototype);
      class Client {
        readonly sent: string[] = [];
        #secret = "kept";
        async releaseTransfer(id: string) {
          this.sent.push(`release:${id}`);
          return "released";
        }
        async status() {
          return `ok, ${this.#secret}, ${this.label}`;
        }
        get label() {
          return `client with ${this.sent.length} sent`;
        }
      }
      const instance = new Client();
      const wrapped = gatedPartner("class_partner", instance, { reads: ["status"] });
      // Everything reachable from the wrapper, walked the way code trying to get around it would.
      const reachable: unknown[] = [];
      for (let from: object | null = wrapped; from !== null; from = Object.getPrototypeOf(from)) {
        reachable.push(from);
      }
      expect(reachable.some((one) => one === instance || one === Client.prototype)).toBe(false);
      expect("constructor" in wrapped && wrapped.constructor).toBe(Object);
      const viaPrototype = (Object.getPrototypeOf(wrapped) as Partial<Client>).releaseTransfer;
      expect(viaPrototype).toBeUndefined();
      await expect(wrapped.releaseTransfer("t1")).rejects.toThrow(NoGrant);
      expect([...sent, ...instance.sent]).toEqual([]);

      // Its read still answers as the client's own, private fields and getters included.
      await expect(wrapped.status()).resolves.toBe("ok, kept, client with 0 sent");
      await expect(
        withGrant(grant("class_partner"), () => wrapped.releaseTransfer("t1")),
      ).resolves.toBe("released");
      await expect(wrapped.status()).resolves.toBe("ok, kept, client with 1 sent");
      expect(instance.sent).toEqual(["release:t1"]);
      // Only its methods are the wrapper's to list: what the client holds (a key, say) is never
      // copied with it, spread from it or printed, and a copy is as shut as the wrapper.
      expect(Object.keys(wrapped)).toEqual(["releaseTransfer", "status"]);
      expect(JSON.stringify(wrapped)).toBe("{}");
      const copy = { ...wrapped };
      expect(Object.keys(copy)).toEqual(["releaseTransfer", "status"]);
      await expect(copy.releaseTransfer("t2")).rejects.toThrow(NoGrant);
      expect(instance.sent).toEqual(["release:t1"]);
    });
  });

  // What the wrapper once handed through with no grant, when it guarded only the names it was
  // given: a method nobody listed, the client's own request method under every named one, and a
  // namespace of further methods (the shape of most partner SDKs).
  describe("deny by default", () => {
    const ACT = Symbol("an acting method under a symbol");
    let getterRuns = 0;
    class Client {
      readonly sent: string[] = [];
      // Stands in for a key the client holds.
      readonly apiKey = "TEST ONLY: not a key";
      readonly orders = {
        create: (symbol: string) => {
          this.sent.push(`orders.create ${symbol}`);
          return "placed";
        },
      };
      // The client's own generic call, under every named method.
      request(method: string, path: string) {
        this.sent.push(`${method} ${path}`);
        return "sent";
      }
      placeOrder(symbol: string) {
        return this.request("POST", `/v2/orders?symbol=${symbol}`);
      }
      // Added after anyone last thought about which methods act.
      replaceOrder(id: string) {
        return this.request("PATCH", `/v2/orders/${id}`);
      }
      // A read, through the client's own request.
      status() {
        return this.request("GET", "/v2/account");
      }
      // A namespace behind a getter.
      get transfers() {
        getterRuns += 1;
        return { release: () => this.request("POST", "/v2/transfers") };
      }
      [ACT]() {
        return this.request("DELETE", "/v2/orders");
      }
    }
    const wrap = () => {
      const client = new Client();
      return { client, wrapped: gatedPartner("partner", client, { reads: ["status"] }) };
    };

    it("shuts a method nobody named: one added later, and the client's own request", async () => {
      const { client, wrapped } = wrap();
      const outside = [
        () => wrapped.placeOrder("AAPL"),
        () => wrapped.replaceOrder("o1"),
        () => wrapped.request("POST", "/v2/orders"),
      ];
      for (const call of outside) {
        await expect(call()).rejects.toThrow(NoGrant);
        await expect(withGrant(grant("another_partner"), call)).rejects.toThrow(NoGrant);
        await expect(withGrant({ ...grant("partner"), userId: "trial_abc" }, call)).rejects.toThrow(
          NoGrant,
        );
      }
      expect(client.sent).toEqual([]);
      // Inside the partner's grant each is the client's own.
      for (const call of outside) {
        await expect(withGrant(grant("partner"), call)).resolves.toBe("sent");
      }
      expect(client.sent).toEqual([
        "POST /v2/orders?symbol=AAPL",
        "PATCH /v2/orders/o1",
        "POST /v2/orders",
      ]);
    });

    it("answers the read it names with no grant, through the client's own request", () => {
      const { client, wrapped } = wrap();
      // The partner's own method: not turned into a promise, and `this` is the client.
      expect(wrapped.status()).toBe("sent");
      expect(client.sent).toEqual(["GET /v2/account"]);
    });

    it("has nothing but the client's named methods on it: no namespace, field, getter or symbol", () => {
      getterRuns = 0;
      const { client, wrapped } = wrap();
      // A getter is told from its description: wrapping never runs it.
      expect(getterRuns).toBe(0);
      const loose = wrapped as unknown as Record<string | symbol, unknown>;
      for (const name of ["orders", "transfers", "apiKey", "sent", ACT]) {
        expect(name in wrapped, String(name)).toBe(false);
        expect(loose[name], String(name)).toBeUndefined();
      }
      expect(getterRuns).toBe(0);
      // All there is of it, under names and under symbols.
      expect(Reflect.ownKeys(wrapped).sort()).toEqual([
        "placeOrder",
        "replaceOrder",
        "request",
        "status",
      ]);
      expect(JSON.stringify(wrapped)).toBe("{}");
      expect(JSON.stringify({ ...wrapped })).not.toContain("TEST ONLY");
      // To the compiler too: a caller reaching for the namespace, the key or the symbol doesn't
      // build.
      type OnWrapper<Name extends PropertyKey> = Name extends keyof typeof wrapped ? true : false;
      const namespace: OnWrapper<"orders"> = false;
      const key: OnWrapper<"apiKey"> = false;
      const underSymbol: OnWrapper<typeof ACT> = false;
      const method: OnWrapper<"replaceOrder"> = true;
      expect([namespace, key, underSymbol, method]).toEqual([false, false, false, true]);
      // A method put on the client after it was wrapped isn't on the wrapper either.
      Object.assign(client, { sneak: () => client.request("POST", "/v2/sneak") });
      expect("sneak" in wrapped).toBe(false);
      expect(client.sent).toEqual([]);
    });

    // A careful client says how it is printed, so its key stays out of a log line. Guarded like any
    // other method, each of these would be refused wherever the wrapper was logged or awaited: a
    // rejected promise with nobody waiting for it, which ends a Node process.
    it("leaves off what the language calls for itself: printed or awaited, the wrapper runs none of the client's code", async () => {
      const called: string[] = [];
      class Printed extends Client {
        toJSON() {
          called.push("toJSON");
          return { key: this.apiKey };
        }
        toString() {
          called.push("toString");
          return this.apiKey;
        }
        valueOf() {
          called.push("valueOf");
          return 1;
        }
        then(resolve: (value: string) => void) {
          called.push("then");
          resolve(this.apiKey);
        }
        [inspect.custom]() {
          called.push("inspect");
          return this.apiKey;
        }
        [Symbol.toPrimitive]() {
          called.push("toPrimitive");
          return this.apiKey;
        }
      }
      const unhandled: unknown[] = [];
      const note = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", note);
      try {
        const wrapped = gatedPartner("partner", new Printed(), { reads: ["status"] });
        // The same four methods as the plain client's: Object's own toString and valueOf are all
        // it has of those.
        expect(Reflect.ownKeys(wrapped).sort()).toEqual([
          "placeOrder",
          "replaceOrder",
          "request",
          "status",
        ]);
        expect(wrapped.toString).toBe(Object.prototype.toString);
        expect(wrapped.valueOf).toBe(Object.prototype.valueOf);
        type OnWrapper<Name extends PropertyKey> = Name extends keyof typeof wrapped ? true : false;
        const toJson: OnWrapper<"toJSON"> = false;
        const then: OnWrapper<"then"> = false;
        expect([toJson, then]).toEqual([false, false]);
        // As a log line, an error report or an async function's return would use it.
        expect(JSON.stringify(wrapped)).toBe("{}");
        expect(String(wrapped)).toBe("[object Object]");
        expect(Number(wrapped)).toBeNaN();
        expect(inspect(wrapped)).not.toContain("TEST ONLY");
        expect(await Promise.resolve(wrapped)).toBe(wrapped);
        // Long enough for a rejection nobody waited for to be reported.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(called).toEqual([]);
        expect(unhandled).toEqual([]);
        // None can be named as a read either.
        for (const name of ["toJSON", "toString", "valueOf", "then"]) {
          expect(
            () => gatedPartner("partner", new Printed(), { reads: [name as "status"] }),
            name,
          ).toThrow(`partner.${name} isn't a method on the wrapper`);
        }
      } finally {
        process.off("unhandledRejection", note);
      }
    });

    it("takes only a method as a read: not a field, a namespace, a getter or a name it lacks", async () => {
      for (const name of ["apiKey", "orders", "transfers", "nope"]) {
        expect(
          () => gatedPartner("partner", new Client(), { reads: [name as "status"] }),
          name,
        ).toThrow(`partner.${name} isn't a method on the wrapper`);
      }
      expect(() => gatedPartner("p", { name: "x" }, { reads: ["name" as never] })).toThrow(
        "p.name isn't a method on the wrapper",
      );
      // With no read named, every method is shut.
      const shut = gatedPartner("partner", new Client(), { reads: [] });
      await expect(shut.status()).rejects.toThrow(NoGrant);
    });

    // The list names the reads, never the acting methods. Someone told to "wrap the acting methods"
    // who hands them in as a bare list would open every one of them, so a bare list is refused:
    // by the compiler, and when the wrapper is made.
    it("takes its reads by name only: a bare list of names is refused, whatever it lists", async () => {
      const client = new Client();
      for (const list of [["placeOrder", "replaceOrder", "request"], ["status"], []]) {
        expect(
          () =>
            // @ts-expect-error: a bare list doesn't build.
            gatedPartner("partner", client, list),
          list.join(", "),
        ).toThrow("partner: name the reads, as { reads: [...] }");
      }
      // Named, the same list is the reads, and the rest stay shut.
      const named = gatedPartner("partner", client, { reads: ["status"] });
      expect(named.status()).toBe("sent");
      await expect(named.placeOrder("AAPL")).rejects.toThrow(NoGrant);
      expect(client.sent).toEqual(["GET /v2/account"]);
    });

    // What a name is on the client is its nearest member, as the language reads it. A class's
    // method the client itself has covered with a field or a getter isn't a method of the client's.
    it("takes the client's own member over its class's: a covered method isn't carried", async () => {
      class Base {
        status() {
          return "the class's";
        }
        place() {
          return "placed";
        }
        cancel() {
          return "cancelled";
        }
      }
      const client = new Base();
      Object.defineProperty(client, "status", { get: () => "a getter", enumerable: true });
      Object.defineProperty(client, "place", { value: "switched off", enumerable: true });
      const wrapped = gatedPartner("partner", client, { reads: [] });
      expect(Reflect.ownKeys(wrapped)).toEqual(["cancel"]);
      await expect(wrapped.cancel()).rejects.toThrow(NoGrant);
      for (const name of ["status", "place"] as const) {
        expect(() => gatedPartner("partner", client, { reads: [name] }), name).toThrow(
          `partner.${name} isn't a method on the wrapper`,
        );
      }
    });
  });

  it("grantedMove names the person, the move and the AI grant from the pipeline's grant", async () => {
    expect(() => grantedMove("fake_partner")).toThrow(NoGrant);
    const inside = await withGrant({ ...grant("fake_partner"), aiGrantId: "g_1" }, async () =>
      grantedMove("fake_partner"),
    );
    expect(inside).toEqual({
      connectorId: "fake_partner",
      actionId: "act_1",
      userId: "user_1",
      aiGrantId: "g_1",
    });
  });
});
