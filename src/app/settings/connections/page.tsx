import { PageShell } from "@/components/page-shell";
import { ConnectionsContent } from "./connections";

// Who can act on your account (spec step 309, docs/connectors.md). It renders whatever the
// permission core's switch says, so Revoke and Cancel always work; allowing a connection and saying
// yes need the core on. Reached from nowhere in sign-up or onboarding (the founder's rule of
// 2026-11-19, src/app/onboarding-no-connectors.test.ts).

// Never kept in the browser's memory (src/lib/page-cache.ts): a revoked grant must never show as live.
export const unstable_dynamicStaleTime = 0;

export default function ConnectionsPage() {
  return (
    <PageShell label="Loading who can act on your account">
      <ConnectionsContent />
    </PageShell>
  );
}
