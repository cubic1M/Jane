import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/case/tick", () => ({
  tick: vi.fn(async () => ({ due: false, done: 0, retried: 0, failed: 0 })),
}));

import { tick } from "@/lib/case/tick";
import { GET } from "./route";

const call = (authorization?: string) =>
  GET(
    new Request("http://localhost/api/cron/tick", {
      headers: authorization ? { authorization } : {},
    }),
  );

describe("GET /api/cron/tick", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "cron-secret";
    vi.mocked(tick).mockClear();
  });

  it("refuses without the cron secret, and does nothing", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect(tick).not.toHaveBeenCalled();
  });

  it("runs the clock once", async () => {
    const response = await call("Bearer cron-secret");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ due: false, done: 0, retried: 0, failed: 0 });
    expect(tick).toHaveBeenCalledOnce();
  });

  it("is scheduled every minute", () => {
    const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as {
      crons: { path: string; schedule: string }[];
    };
    expect(crons.find((c) => c.path === "/api/cron/tick")?.schedule).toBe("* * * * *");
  });
});
