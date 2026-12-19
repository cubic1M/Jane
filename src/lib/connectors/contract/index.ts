import { alpacaContract, type AlpacaContractOptions } from "./alpaca";
import { formatContract, type ContractResult } from "./shape";

// `npm run connectors:contract`: Alpaca's sandbox through the adapter's own calls, the real answers
// through its own parse, the fields it expected and didn't get, and a yes or no per step. Local only:
// refused under CI, before anything is sent. Every request goes through the host guard (./guard.ts),
// so it reaches Alpaca's sandbox and nothing else. Restored from b4adeb942 (Lean cut 8, #2473) by
// the founders' decision of 2026-12-18, cut to Alpaca.

export class NotLocal extends Error {
  constructor() {
    super("The contract run is local only, never in CI.");
    this.name = "NotLocal";
  }
}

export async function runContracts(
  env: Record<string, string | undefined>,
  options: AlpacaContractOptions,
): Promise<ContractResult[]> {
  if (env.CI) throw new NotLocal();
  try {
    return [await alpacaContract(env, options)];
  } catch (error) {
    // Its name only: an error can carry what a partner sent.
    return [
      {
        connector: "Alpaca Broker API (sandbox)",
        reachable: null,
        parsed: false,
        created: [],
        mismatches: [],
        checks: [],
        note: `stopped: ${error instanceof Error ? error.name : "unknown"}`,
      },
    ];
  }
}

export { formatContract };
