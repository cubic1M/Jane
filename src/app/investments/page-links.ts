import type { Route } from "next";
import { isHiddenPage } from "@/config/hidden-pages";

type PageLink = { href: Route; label: string };

const PAGES: readonly PageLink[] = [
  { href: "/investments/review", label: "Portfolio review" },
  { href: "/investments/fees", label: "Fees" },
  { href: "/investments/profile", label: "Investor profile" },
];

// The investing pages linked under the heading.
export function investingPageLinks(): PageLink[] {
  return PAGES.filter((n) => !isHiddenPage(n.href));
}
