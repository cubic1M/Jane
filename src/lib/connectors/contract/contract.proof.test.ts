import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withGrant } from "../gate";
import { recordedAbout, type FixtureName, type Recording } from "./alpaca";
import { formatContract, runContracts } from "./index";

// The contract run (`npm run connectors:contract`): real calls to Alpaca's Broker API sandbox with
// the founders' sandbox keys, from their own machine. Excluded from every normal test run (a
// .proof.test.ts) and run only with CONNECTOR_CONTRACT=1; under CI it is refused before anything is
// sent, and fails. Prints names and yes or no only. CONNECTOR_RECORD=1 writes each answer, cleaned
// to the fields Jane reads, over the fixtures shaped from Alpaca's documented examples. It can take
// most of an hour: the buy waits up to 45 minutes for its deposit to land (./alpaca.ts).

const FIXTURES = join("src", "lib", "connectors", "alpaca", "__fixtures__");

function record(name: FixtureName, recording: Recording) {
  const about = recordedAbout(new Date().toISOString().slice(0, 10));
  const text = JSON.stringify({ about, ...recording }, null, 2);
  writeFileSync(join(FIXTURES, `${name}.json`), `${text}\n`);
}

describe.runIf(process.env.CONNECTOR_CONTRACT === "1")("Alpaca's sandbox contract", () => {
  it(
    "runs the adapter's calls against the sandbox, names and yes or no only",
    { timeout: 60 * 60 * 1000 },
    async () => {
      let requests = 0;
      const send: typeof fetch = (input, init) => {
        requests += 1;
        return fetch(input, init);
      };
      const results = await runContracts(process.env, {
        send,
        // The grant the pipeline opens around an adapter's act, for this run's own test calls.
        inGrant: (connectorId, run) =>
          withGrant(
            { connectorId, actionId: "contract-run", userId: "contract-run", aiGrantId: null },
            run,
          ),
        record: process.env.CONNECTOR_RECORD === "1" ? record : undefined,
      });
      process.stdout.write(
        `\n${results.map(formatContract).join("\n")}\nRequests sent: ${requests}\n\n`,
      );
      expect(results.length).toBeGreaterThan(0);
    },
  );
});
