import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined), after: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("@/lib/session", () => ({ getSessionState: vi.fn() }));
vi.mock("@/lib/join/consent", () => ({ joinStatus: vi.fn() }));
vi.mock("@/lib/join/sent", () => ({ joinSentTo: vi.fn(async () => "sam@gmial.test") }));
vi.mock("./sign-in", () => ({ SignIn: () => null }));
vi.mock("./join-form", () => ({ JoinForm: () => null }));

import { TERMS_VERSION } from "@/config/legal";
import { joinStatus } from "@/lib/join/consent";
import { getSessionState } from "@/lib/session";
import { JoinForm } from "./join-form";
import JoinSignUpPage from "./page";
import { SignIn } from "./sign-in";
import { Step } from "./step";

const searchParams = Promise.resolve({});
const PHONE = "+16505550123";
const OWN = { email: "sam@example.test" };
const session = (over: object = {}, mfaPending = false) =>
  vi.mocked(getSessionState).mockResolvedValue({
    user: { id: "u1", email: "sam@example.test", termsVersion: TERMS_VERSION, ...over },
    mfaPending,
  } as never);
const production = () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(joinStatus).mockResolvedValue({ consented: false, phone: null, bankLinked: false });
});
afterEach(() => vi.unstubAllEnvs());

describe("/join", () => {
  it("is not found in production", async () => {
    production();
    await expect(JoinSignUpPage({ searchParams })).rejects.toThrow("not-found");
  });

  it("is there everywhere else", async () => {
    await expect(JoinSignUpPage({ searchParams })).resolves.toBeTruthy();
  });

  it("offers the sign-in to someone signed out, and to a sample person", async () => {
    vi.mocked(getSessionState).mockResolvedValue(null);
    expect((await Step({ searchParams })).type).toBe(SignIn);
    session({ id: "trial_abc" });
    expect((await Step({ searchParams })).type).toBe(SignIn);
    expect(joinStatus).not.toHaveBeenCalled();
  });

  it("fills in the typed address only on the way back from check your email", async () => {
    vi.mocked(getSessionState).mockResolvedValue(null);
    expect((await Step({ searchParams })).props.typed).toBeNull();
    const again = Promise.resolve({ again: "1" });
    expect((await Step({ searchParams: again })).props.typed).toBe("sam@gmial.test");
  });

  it("asks for the two-factor code, and comes back", async () => {
    session({}, true);
    await expect(Step({ searchParams })).rejects.toThrow("redirect:/mfa?next=/join");
  });

  it("has no Terms step: a new person gets the form straight away", async () => {
    session({ termsVersion: null });
    expect((await Step({ searchParams })).type).toBe(JoinForm);
  });

  it("isn't done without today's Terms: the form records them again", async () => {
    session({ termsVersion: "2020-01-01" });
    vi.mocked(joinStatus).mockResolvedValue({ consented: true, phone: PHONE, bankLinked: true });
    const step = await Step({ searchParams });
    expect(step.type).toBe(JoinForm);
    expect(step.props).toEqual({ ...OWN, savedPhone: PHONE, bankLinked: true, finished: false });
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
  ])("shows the form while consented=%s and bank=%s", async (consented, bankLinked) => {
    session();
    const phone = consented ? PHONE : null;
    vi.mocked(joinStatus).mockResolvedValue({ consented, phone, bankLinked });
    const step = await Step({ searchParams });
    expect(step.type).toBe(JoinForm);
    expect(step.props).toEqual({ ...OWN, savedPhone: phone, bankLinked, finished: false });
  });

  it("is done with both consents and a bank, with that person's own number and no one else's", async () => {
    session();
    vi.mocked(joinStatus).mockResolvedValue({ consented: true, phone: PHONE, bankLinked: true });
    const step = await Step({ searchParams });
    expect(step.props).toEqual({ ...OWN, savedPhone: PHONE, bankLinked: true, finished: true });
    expect(joinStatus).toHaveBeenCalledTimes(1);
    expect(joinStatus).toHaveBeenCalledWith("u1");
  });
});
