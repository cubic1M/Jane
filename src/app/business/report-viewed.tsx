"use client";

import { useEffect, useRef } from "react";
import { reportViewed } from "./actions";

// Says the report was opened, once, from an effect: a page that loads ahead of time or comes back from
// the browser's memory is not someone looking at it (src/lib/page-opened.ts).
export function ReportViewed({ billId }: { billId: string }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void reportViewed(billId);
  }, [billId]);
  return null;
}
