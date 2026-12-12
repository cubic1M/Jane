import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { AREA_TABS, PROFILE_TABS, SETTINGS_TAB, TABS, tabFor, tabsClaiming } from "./navigation";

// Spec step 79: every signed-in page belongs to exactly one tab. The page list is read
// from src/app, so a new page without a tab fails here.

const APP = join(process.cwd(), "src", "app");

// Each page's file, by its URL ("/report/[findingId]"); a route group ("(auth)") isn't in it.
const FILES = new Map<string, string>();

// Every page.tsx under src/app, as its URL.
function pages(dir = APP): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pages(path);
    if (entry.name !== "page.tsx") return [];
    const route = relative(APP, dir)
      .split(sep)
      .filter((segment) => segment && !segment.startsWith("("))
      .join("/");
    FILES.set(`/${route}`, path);
    return [`/${route}`];
  });
}

const fileOf = (route: string) => FILES.get(route) ?? join(APP, ...route.split("/"), "page.tsx");

// Pages outside the menu: signed out, mid sign-in, after deleting, and the team's own.
const OUTSIDE = [
  "/",
  "/login",
  "/login/check-email",
  "/login/continue",
  "/signup",
  "/privacy",
  "/terms",
  "/terms/accept",
  "/security",
  "/offline",
  "/goodbye",
  "/unsubscribe",
  "/mfa",
  "/scanning",
  // Spec step 139: a shared savings total.
  "/s/[token]",
  // Spec step 222: a read-only link for an accountant.
  "/accountant/[token]",
  // Spec step 213: a gift link to a child's college fund.
  "/gift/[token]",
  // A beta user's share link: the invite page a friend lands on.
  "/join/[code]",
];
// The bill check (/business) is its own small product, reached by its address: not in the menu.
const outside = (route: string) =>
  OUTSIDE.includes(route) || route.startsWith("/admin") || route.startsWith("/business");

describe("navigation", () => {
  const all = pages();

  it("finds the app's pages", () => {
    expect(all).toContain("/home");
    expect(all).toContain("/report/[findingId]");
    expect(all.length).toBeGreaterThan(30);
  });

  it("puts every signed-in page in exactly one tab", () => {
    for (const route of all.filter((r) => !outside(r))) {
      expect(tabsClaiming(route), route).toHaveLength(1);
    }
  });

  it("puts every page with the app header in a tab", () => {
    for (const route of all) {
      if (readFileSync(fileOf(route), "utf8").includes("<AppHeader")) {
        expect(outside(route), route).toBe(false);
        expect(tabFor(route), route).not.toBeNull();
      }
    }
  });

  it("leaves sign-in and admin pages out", () => {
    for (const route of all.filter(outside)) expect(tabFor(route), route).toBeNull();
  });

  it("maps the pages people know to the agreed tabs", () => {
    expect(tabFor("/home")).toBe("today");
    for (const path of ["/jane", "/plan", "/report", "/report/abc", "/actions"]) {
      expect(tabFor(path), path).toBe("jane");
    }
    for (const path of ["/money", "/bills", "/subscriptions", "/transfers"]) {
      expect(tabFor(path), path).toBe("money");
    }
    for (const path of ["/goals", "/net-worth"]) {
      expect(tabFor(path), path).toBe("ahead");
    }
    expect(tabFor("/investments/fees")).toBe("investments");
    // Debt is the loans tab's other half, and the tax-time pack is a taxes page.
    for (const path of ["/loans", "/loans/mortgage", "/debt"]) {
      expect(tabFor(path), path).toBe("loans");
    }
    expect(tabFor("/insurance/claims")).toBe("insurance");
    for (const path of ["/taxes", "/taxes/file", "/tax-pack"]) {
      expect(tabFor(path), path).toBe("taxes");
    }
    for (const path of ["/ahead", "/afford", "/deadlines", "/life-events", "/check-in", "/year"]) {
      expect(tabFor(path), path).toBe("ahead");
    }
    expect(tabFor("/chat")).toBe("chat");
    // Documents, things you own and the household are under Settings.
    for (const path of [
      "/settings",
      "/settings/team-access",
      "/connect",
      "/import",
      "/documents",
      "/things",
      "/household",
      "/household/join",
    ]) {
      expect(tabFor(path), path).toBe("settings");
    }
  });

  it("matches whole path segments, not prefixes", () => {
    expect(tabFor("/homework")).toBeNull();
    expect(tabFor("/plans")).toBeNull();
  });

  it("keeps the chat as a tab of its own, each tab linking to its own first page", () => {
    expect(TABS[0].key).toBe("chat");
    for (const tab of [...TABS, SETTINGS_TAB]) expect(tab.paths[0]).toBe(tab.href);
  });

  // The home hub (docs/design/home-hub.md): the areas along the top, in the agreed order.
  it("lists the areas along the top in the agreed order", () => {
    expect(AREA_TABS.map((t) => t.label)).toEqual([
      "Home",
      "Spending & bills",
      "Insurance",
      "Loans & credit",
      "Taxes",
      "Investing",
      "Plans & goals",
    ]);
    expect(AREA_TABS.map((t) => t.href)).toEqual([
      "/home",
      "/money",
      "/insurance",
      "/loans",
      "/taxes",
      "/investments",
      "/ahead",
    ]);
  });

  it("puts What Jane did and Settings in the profile menu, and every tab somewhere", () => {
    expect(PROFILE_TABS.map((t) => t.label)).toEqual(["What Jane did", "Settings"]);
    const shown = [...AREA_TABS, ...PROFILE_TABS].map((t) => t.key);
    for (const tab of TABS.filter((t) => t.key !== "chat"))
      expect(shown, tab.key).toContain(tab.key);
  });

  it("reaches every signed-in page from the top bar, the profile menu or an area's hub", () => {
    const menuPaths = [...TABS, SETTINGS_TAB].flatMap((t) => t.paths);
    for (const route of all.filter((r) => !outside(r))) {
      expect(
        menuPaths.some((path) => route === path || route.startsWith(`${path}/`)),
        route,
      ).toBe(true);
    }
  });
});
