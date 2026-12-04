import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { takeTurnsWithTheWayIn } from "@/test-setup/join-way-turn";
import { JOIN_PLACE_CODE, generateCode, holdJoinPlace, redeemInvite } from "@/lib/invites";
import { releaseUnclaimedInvites } from "@/lib/retention";
import { AS_SYSTEM_SQL } from "@/lib/rls";

// A redemption and the nightly release with two codes in play: both write a real code's row and the
// JOIN-PAGE row, so both must take them in one order. Runs against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

// Places made this long ago are this file's alone, so a release up to then touches nothing else.
const LONG_AGO = new Date("1999-06-01T00:00:00Z");
const UP_TO = new Date("2000-01-01T00:00:00Z");
// How long a statement may take to arrive at a held row before the test gives up on it.
const ARRIVES_WITHIN_MS = 10_000;

describe.runIf(url)("two codes, a redemption and the nightly release", () => {
  takeTurnsWithTheWayIn(url);
  let client: PrismaClient;
  const emails: string[] = [];
  const codes: string[] = [];
  const address = () => {
    const email = `join-release-${crypto.randomUUID()}@example.com`;
    emails.push(email);
    return email;
  };
  // `first` decides where its id sorts: before every other code's, or after.
  const code = async (first: "0" | "zz") => {
    const id = `${first}-${crypto.randomUUID()}`;
    codes.push(id);
    return client.inviteCode.create({ data: { id, code: generateCode(), maxUses: 5 } });
  };
  const wayIn = () => client.inviteCode.findUniqueOrThrow({ where: { code: JOIN_PLACE_CODE } });
  // Someone else's transaction on the code rows, as the system.
  const other = async () => {
    const connection = new Client({ connectionString: url });
    await connection.connect();
    await connection.query("BEGIN");
    await connection.query(AS_SYSTEM_SQL);
    return connection;
  };
  const take = (connection: Client, id: string, wait = "") =>
    connection.query(`SELECT 1 FROM invite_codes WHERE id = $1 FOR NO KEY UPDATE ${wait}`, [id]);
  // Returns once a statement on the code rows is stuck behind `holder`: only then do the two
  // contend. Asked on a connection of its own, since a transaction sees pg_stat_activity frozen.
  const blockedBehind = async (holder: Client) => {
    const { pid } = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0];
    const watcher = new Client({ connectionString: url });
    await watcher.connect();
    try {
      const until = Date.now() + ARRIVES_WITHIN_MS;
      while (Date.now() < until) {
        const { rowCount } = await watcher.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE $1::int = ANY(pg_blocking_pids(pid)) AND query ILIKE '%invite_codes%'`,
          [pid],
        );
        if (rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("nothing came to wait on the held row");
    } finally {
      await watcher.end();
    }
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.betaAccess.deleteMany({ where: { email: { in: emails } } });
    await client.inviteCode.deleteMany({ where: { id: { in: codes } } });
    await client.$disconnect();
  });

  it("takes the two rows of a take-over lowest id first", { timeout: 30_000 }, async () => {
    const email = address();
    await holdJoinPlace(email);
    const typed = await code("zz"); // After the way in's id.
    const holder = await other();
    try {
      await take(holder, (await wayIn()).id);
      const redeeming = redeemInvite(typed.code, email);
      redeeming.catch(() => undefined);
      await blockedBehind(holder);
      await take(holder, typed.id);
      await holder.query("COMMIT");
      expect(await redeeming).toBe("ok");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
    }
  });

  // Which row an unordered update would meet first is up to the database's plan, differing from one
  // pair of ids to the next: a single pair would let that order through about half the time.
  const PAIRS = 10;

  it("releases places on two codes lowest id first", { timeout: 60_000 }, async () => {
    for (let pair = 0; pair < PAIRS; pair++) {
      const high = await code("zz");
      const low = await code("0");
      for (const owner of [high, low]) {
        await client.betaAccess.create({
          data: { email: address(), inviteCodeId: owner.id, createdAt: LONG_AGO },
        });
        await client.inviteCode.update({ where: { id: owner.id }, data: { uses: 1 } });
      }
      const holder = await other();
      try {
        await take(holder, low.id);
        const releasing = releaseUnclaimedInvites(UP_TO);
        releasing.then(undefined, () => undefined);
        await blockedBehind(holder);
        // Waiting on the lower row, it can't be holding the higher one.
        await take(holder, high.id, "NOWAIT");
        await holder.query("COMMIT");
        expect(await releasing).toBe(2);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }
      for (const owner of [low, high]) {
        expect((await client.inviteCode.findUniqueOrThrow({ where: { id: owner.id } })).uses).toBe(
          0,
        );
      }
    }
  });

  it("both finish when a redemption meets a release of one place on its code and one on the way in", async () => {
    for (let trial = 0; trial < 12; trial++) {
      const typed = await code(trial % 2 ? "0" : "zz");
      const [mine, onTyped, onWay] = [address(), address(), address()];
      await holdJoinPlace(mine);
      await holdJoinPlace(onWay);
      await client.betaAccess.update({ where: { email: onWay }, data: { createdAt: LONG_AGO } });
      await client.betaAccess.create({
        data: { email: onTyped, inviteCodeId: typed.id, createdAt: LONG_AGO },
      });
      await client.inviteCode.update({ where: { id: typed.id }, data: { uses: 1 } });
      const [redeemed, released] = await Promise.all([
        redeemInvite(typed.code, mine),
        releaseUnclaimedInvites(UP_TO),
      ]);
      expect([redeemed, released]).toEqual(["ok", 2]);
      expect((await client.inviteCode.findUniqueOrThrow({ where: { id: typed.id } })).uses).toBe(1);
    }
  });
});
