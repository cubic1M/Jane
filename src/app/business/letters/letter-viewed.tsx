"use client";

import { useEffect, useRef } from "react";
import { letterViewed } from "./actions";

// Says the letter was opened, once, from an effect (src/lib/page-opened.ts).
export function LetterViewed({ letterId }: { letterId: string }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void letterViewed(letterId);
  }, [letterId]);
  return null;
}
