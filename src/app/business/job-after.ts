import { after } from "next/server";
import { runJob } from "@/lib/jobs";

// Starts the read right away, after the response has gone; the job runner picks it up if this does not
// finish.
export function jobAfter(jobId: string | null): void {
  if (jobId) after(() => runJob(jobId).then(() => undefined));
}
