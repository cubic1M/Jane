import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoadingBar } from "@/components/loading-bar";
import { ViewTracker } from "@/components/view-tracker";
import { joinPageOn } from "@/config/join";
import "../landing.css";
import { LandingTheme } from "../landing-theme";
import { QUIET } from "./look";
import type { JoinParams } from "./sign-in";
import { Step } from "./step";

// The one-page sign-up for Jane's texting loop (src/config/join.ts): sign in, give a number, tick
// two boxes, link a bank. Nothing links here yet, and in production it isn't there at all.

export const metadata: Metadata = { title: "Join Jane", robots: { index: false, follow: false } };

// Never kept in the browser's memory (src/lib/page-cache.ts). It follows a sign-in and a bank link.
export const unstable_dynamicStaleTime = 0;

export default async function JoinSignUpPage({ searchParams }: { searchParams: JoinParams }) {
  await connection();
  // Before anything streams, so the answer is a real 404.
  if (!joinPageOn()) notFound();
  return (
    <main className="landing flex w-full flex-1 flex-col">
      <LandingTheme />
      <ViewTracker event="join_viewed" />
      <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-6 px-6 py-12">
        <p className={QUIET}>
          <span aria-hidden="true">[ </span>your financial controller
          <span aria-hidden="true"> ]</span>
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-[var(--landing-hi)] sm:text-4xl">
          Join Jane
          <span aria-hidden="true" className="ascii-cursor">
            _
          </span>
        </h1>
        <Suspense fallback={<LoadingBar />}>
          <Step searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
