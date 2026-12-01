import { PageShell } from "@/components/page-shell";
import { MemoryContent } from "./memory-content";

export default function MemoryPage() {
  return (
    <PageShell label="Loading what Jane knows">
      <MemoryContent />
    </PageShell>
  );
}
