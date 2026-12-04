import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { devices, expect, test } from "@playwright/test";
import { E2E_AUTH_SECRET, E2E_DATABASE_URL } from "./db";

// The two sign-in buttons on /join are one box. The Google one only shows with Google's keys, which
// the suite's own server doesn't have (the /login and /signup specs expect none), so this starts a
// second copy of the same build with made-up ones. The Google button is never pressed.
test.skip(
  !E2E_DATABASE_URL || process.env.E2E_PROD !== "1",
  "needs a production build (E2E_PROD=1) and a scratch database",
);
test.setTimeout(120_000);

let server: ChildProcess | undefined;
let base = "";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

test.beforeAll(async () => {
  const port = await freePort();
  base = `http://localhost:${port}`;
  server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(port)],
    {
      stdio: "ignore",
      env: {
        ...process.env,
        DATABASE_URL: E2E_DATABASE_URL,
        DIRECT_URL: E2E_DATABASE_URL,
        AUTH_SECRET: E2E_AUTH_SECRET,
        TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
        AUTH_URL: base,
        AUTH_TRUST_HOST: "true",
        AUTH_GOOGLE_ID: "made-up.apps.googleusercontent.com",
        AUTH_GOOGLE_SECRET: "not-a-secret",
        RESEND_API_KEY: "",
        ANTHROPIC_API_KEY: "",
      },
    },
  );
  await expect
    .poll(async () => (await fetch(`${base}/join`).catch(() => null))?.status, { timeout: 60_000 })
    .toBe(200);
});

test.afterAll(() => {
  server?.kill();
});

function box(element: Element) {
  const at = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return {
    width: at.width,
    height: at.height,
    left: at.left,
    top: at.top,
    bottom: at.bottom,
    radius: [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ].join(" "),
    border: [
      style.borderTopWidth,
      style.borderRightWidth,
      style.borderBottomWidth,
      style.borderLeftWidth,
    ].join(" "),
  };
}

const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: devices["Pixel 7"],
};
const GOOGLE_COLOURS = {
  light: ["rgb(255, 255, 255)", "rgb(116, 119, 117)", "rgb(31, 31, 31)"],
  dark: ["rgb(19, 19, 20)", "rgb(142, 145, 143)", "rgb(227, 227, 227)"],
};

for (const [size, device] of Object.entries(SIZES)) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the two sign-in buttons are one box, ${size}, ${scheme}`, async ({ browser }) => {
      const context = await browser.newContext({
        ...device,
        colorScheme: scheme,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.goto(`${base}/join`);
        const emailButton = page.getByRole("button", { name: "Email me a link" });
        const googleButton = page.getByRole("button", { name: "Continue with Google" });
        await expect(googleButton).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        const email = await emailButton.evaluate(box);
        const google = await googleButton.evaluate(box);
        const field = await page.getByRole("textbox", { name: "Email" }).evaluate(box);
        expect(google.width).toBe(email.width);
        expect(google.height).toBe(email.height);
        expect(google.left).toBe(email.left);
        expect(google.radius).toBe(email.radius);
        expect(google.border).toBe(email.border);
        expect(email).toMatchObject({
          width: field.width,
          height: 48,
          radius: "0px 0px 0px 0px",
          border: "1px 1px 1px 1px",
        });
        // One group: as far from the first button as the first is from the field.
        expect(google.top - email.bottom).toBeCloseTo(email.top - field.bottom, 1);

        // And still Google's: its colours, its face, its G at 20px, its words.
        const own = await googleButton.evaluate((button) => {
          const style = getComputedStyle(button);
          const logo = button.querySelector("svg")!.getBoundingClientRect();
          return {
            colours: [style.backgroundColor, style.borderTopColor, style.color],
            face: style.fontFamily.split(",")[0],
            type: `${style.fontWeight} ${style.fontSize}/${style.lineHeight}`,
            logo: [logo.width, logo.height],
          };
        });
        expect(own).toEqual({
          colours: GOOGLE_COLOURS[scheme],
          face: expect.stringContaining("Google Sans"),
          type: "500 14px/20px",
          logo: [20, 20],
        });
        await expect(googleButton).toHaveText("Continue with Google");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      } finally {
        await context.close();
      }
    });
  }
}
