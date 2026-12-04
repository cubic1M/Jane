import Link from "next/link";
import { JOIN_TERMS_LINE } from "@/config/join";
import { LINK } from "./look";

const PAGES: Record<string, string> = { Terms: "/terms", "Privacy Policy": "/privacy" };

// The line under the boxes, its two names linked. In a new tab, so reading them keeps the form.
export function TermsLine() {
  return (
    <p className="text-sm">
      {JOIN_TERMS_LINE.split(/(Terms|Privacy Policy)/).map((part, i) =>
        PAGES[part] ? (
          <Link key={i} href={PAGES[part]} target="_blank" className={LINK}>
            {part}
          </Link>
        ) : (
          part
        ),
      )}
    </p>
  );
}
