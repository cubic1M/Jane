import Link from "next/link";
import { JOIN_PATH } from "@/config/join";
import { joinSentTo } from "@/lib/join/sent";

// Someone who asked for their link on /join: the address they typed, so a typo shows, and the way
// back there. /login's way back would ask them for an invite.
function FromJoin({ typed }: { typed: string }) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Check your email</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        Jane is sending a sign-in link to{" "}
        <span data-private className="font-semibold break-all">
          {typed}
        </span>
        . It works once and expires in an hour.
      </p>
      <p className="text-zinc-600 dark:text-zinc-400">
        Nothing arrived? Check spam, and that the address is right.
      </p>
      <Link href={`${JOIN_PATH}?again=1`} className="font-medium underline hover:no-underline">
        Use a different email
      </Link>
    </div>
  );
}

export default async function CheckEmailPage() {
  const typed = await joinSentTo();
  if (typed) return <FromJoin typed={typed} />;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Check your email</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        If this address has a Jane account or an invite, a sign-in link is on its way. It works once
        and expires in an hour.
      </p>
      <p className="text-zinc-600 dark:text-zinc-400">
        Nothing arrived? Check spam, or{" "}
        <Link href="/signup" className="font-medium underline">
          sign up with an invite
        </Link>
        .
      </p>
      <Link href="/login" className="font-medium text-emerald-700 hover:underline">
        Use a different email
      </Link>
    </div>
  );
}
