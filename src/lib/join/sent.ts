import { cookies } from "next/headers";
import { joinPageOn } from "@/config/join";

// The address just typed on /join, kept in that browser for as long as its link works, so "check
// your email" can show it and lead back to /join to put a typo right. Never in an address or a log.
export const JOIN_SENT_COOKIE = "fc_join_sent";

export async function joinSentTo(): Promise<string | null> {
  // Read before the switch is looked at, so no page that calls this is built once for everyone.
  const typed = (await cookies()).get(JOIN_SENT_COOKIE)?.value;
  if (!joinPageOn() || !typed || typed.length > 254 || !typed.includes("@")) return null;
  return typed;
}
