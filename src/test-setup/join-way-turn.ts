import { Client } from "pg";
import { afterAll, beforeAll } from "vitest";

// The sign-up page's way in (/join) is one invite_codes row for every test file, and some of them
// turn it off or hold it locked for a moment; and one that runs the nightly release gives up every
// old unclaimed place, another file's among them. Such files take turns, on a lock held by its own
// connection and let go when that closes. Call inside the file's describe.
export function takeTurnsWithTheWayIn(url: string | undefined) {
  let turn: Client | undefined;
  beforeAll(async () => {
    turn = new Client({ connectionString: url });
    await turn.connect();
    await turn.query("SELECT pg_advisory_lock(hashtext('join-way-tests'))");
  }, 120_000);
  afterAll(async () => {
    await turn?.end();
  });
}
