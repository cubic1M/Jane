// A write transaction that Postgres aborted for a deadlock (40P01) or a serialization failure (40001)
// changed nothing, so it is safe to run once more. Anything else, and a second abort, is raised as it was.
const ABORT_TEXT = /deadlock detected|40P01|40001|could not serialize access/i;

export function isRetryableAbort(error: unknown): boolean {
  const seen = new Set<unknown>();
  const look = (e: unknown, depth: number): boolean => {
    if (!e || typeof e !== "object" || seen.has(e) || depth > 4) return false;
    seen.add(e);
    const o = e as Record<string, unknown>;
    if (o.code === "P2034" || o.code === "40P01" || o.code === "40001") return true;
    if (o.originalCode === "40P01" || o.originalCode === "40001") return true;
    if (typeof o.message === "string" && ABORT_TEXT.test(o.message)) return true;
    return [o.cause, o.meta, o.driverAdapterError].some((v) => look(v, depth + 1));
  };
  return look(error, 0);
}

export async function retryOnceOnAbort<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isRetryableAbort(error)) throw error;
    return run();
  }
}
