import { describe, expect, it } from "vitest";
import { JOIN_PAGE, joinPageOn } from "./join";

// The sign-up page's off switch: off for real people until a lawyer has read the wording.

describe("the sign-up page's switch", () => {
  it("is off in production and on elsewhere", () => {
    expect(JOIN_PAGE).toEqual({ production: false, local: true });
  });

  it.each([
    ["tests", { NODE_ENV: "test" }],
    ["a dev server", { NODE_ENV: "development" }],
    ["a build served on localhost", { NODE_ENV: "production", AUTH_URL: "http://localhost:3000" }],
    ["a build on a .localhost name", { NODE_ENV: "production", AUTH_URL: "http://a.localhost:7" }],
    ["a build on 127.0.0.1", { NODE_ENV: "production", AUTH_URL: "http://127.0.0.1:3000" }],
  ])("is on in %s", (_, env) => {
    expect(joinPageOn(env)).toBe(true);
  });

  it.each([
    ["the live site", { AUTH_URL: "https://jane-dusky.vercel.app" }],
    ["the live site with no address set", {}],
    ["an address that can't be read", { AUTH_URL: "localhost" }],
    ["a look-alike host", { AUTH_URL: "https://localhost.example.com" }],
    ["another look-alike", { AUTH_URL: "https://examplelocalhost" }],
    ["localhost only in the path", { AUTH_URL: "https://example.com/localhost" }],
    // A deployment whose address was copied from a developer's .env.
    [
      "a Vercel production deployment saying it is localhost",
      { VERCEL: "1", VERCEL_ENV: "production", AUTH_URL: "http://localhost:3000" },
    ],
    [
      "a Vercel preview saying it is localhost",
      { VERCEL: "1", VERCEL_ENV: "preview", AUTH_URL: "http://localhost:3000" },
    ],
    ["anything Vercel runs", { VERCEL: "1", AUTH_URL: "http://localhost:3000" }],
    [
      "anything with a Vercel environment",
      { VERCEL_ENV: "preview", AUTH_URL: "http://a.localhost" },
    ],
    ["a Vercel deployment that calls itself development", { VERCEL: "1", NODE_ENV: "development" }],
  ])("is off on %s", (_, env) => {
    expect(joinPageOn({ NODE_ENV: "production", ...env })).toBe(false);
  });
});
