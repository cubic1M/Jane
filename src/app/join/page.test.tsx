import { renderToStaticMarkup } from "react-dom/server";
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
vi.mock("@/lib/session", () => ({ getSessionState: vi.fn(), getCurrentUser: vi.fn() }));
vi.mock("@/lib/join/consent", () => ({ joinStatus: vi.fn() }));
vi.mock("@/lib/terms", () => ({ acceptTerms: vi.fn() }));
vi.mock("./sign-in", () => ({ SignIn: () => null }));
vi.mock("./terms", () => ({ Terms: () => null }));
vi.mock("./join-form", () => ({ JoinForm: () => null }));

import { TERMS_VERSION } from "@/config/legal";
import { joinStatus } from "@/lib/join/consent";
import { getCurrentUser, getSessionState } from "@/lib/session";
import { acceptTerms } from "@/lib/terms";
import { acceptTermsToJoin } from "./actions";
import { Done } from "./done";
import { JoinForm } from "./join-form";
import JoinSignUpPage from "./page";
import { SignIn } from "./sign-in";
import { Step } from "./step";
import { Terms } from "./terms";

const searchParams = Promise.resolve({});
const session = (over: object = {}, mfaPending = false) =>
  vi.mocked(getSessionState).mockResolvedValue({
    user: { id: "u1", termsVersion: TERMS_VERSION, ...over },
    mfaPending,
  } as never);
const production = () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
};
const agreed = () => {
  const form = new FormData();
  form.set("consent", "on");
  return form;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(joinStatus).mockResolvedValue({ consented: false, bankLinked: false });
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

  it("asks for the two-factor code, and comes back", async () => {
    session({}, true);
    await expect(Step({ searchParams })).rejects.toThrow("redirect:/mfa?next=/join");
  });

  it("asks for the Terms before the form", async () => {
    session({ termsVersion: null });
    expect((await Step({ searchParams })).type).toBe(Terms);
    expect(joinStatus).not.toHaveBeenCalled();
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
  ])("shows the form while consented=%s and bank=%s", async (consented, bankLinked) => {
    session();
    vi.mocked(joinStatus).mockResolvedValue({ consented, bankLinked });
    const step = await Step({ searchParams });
    expect(step.type).toBe(JoinForm);
    expect(step.props).toEqual({ bankLinked });
  });

  it("is done with both consents and a bank, and reads only that person", async () => {
    session();
    vi.mocked(joinStatus).mockResolvedValue({ consented: true, bankLinked: true });
    expect((await Step({ searchParams })).type).toBe(Done);
    expect(joinStatus).toHaveBeenCalledWith("u1");
    expect(renderToStaticMarkup(<Done />)).toContain("Jane is reading your accounts");
  });
});

describe("accepting the Terms on /join", () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: "u1" } as never);
  });

  it("records the yes as /terms/accept does, and comes back", async () => {
    await expect(acceptTermsToJoin(agreed())).rejects.toThrow("redirect:/join");
    expect(acceptTerms).toHaveBeenCalledWith("u1", { via: "prompt" });
  });

  it("needs the box ticked", async () => {
    await expect(acceptTermsToJoin(new FormData())).rejects.toThrow("error=ConsentRequired");
    expect(acceptTerms).not.toHaveBeenCalled();
  });

  it("records nothing signed out, for a sample person, or in production", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    await expect(acceptTermsToJoin(agreed())).rejects.toThrow("redirect:/login");
    vi.mocked(getCurrentUser).mockResolvedValue({ id: "trial_abc" } as never);
    await expect(acceptTermsToJoin(agreed())).rejects.toThrow("redirect:/join");
    production();
    await expect(acceptTermsToJoin(agreed())).rejects.toThrow("not-found");
    expect(acceptTerms).not.toHaveBeenCalled();
  });
});
