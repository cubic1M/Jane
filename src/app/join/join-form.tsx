"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { JOIN_BOXES } from "@/config/join";
import { LINKING_FULL_CODE, LINKING_FULL_WORDS } from "@/config/plaid-items";
import { sendEvent } from "@/lib/analytics-client";
import { normalizeUsPhone } from "@/lib/join/phone";
import { JOIN_PHONE_WORDS, SHOWN_WORDING } from "@/lib/join/request";
import { Bracketed } from "./bracketed";
import { Done } from "./done";
import { BUTTON, LINK, QUIET } from "./look";
import { loadPlaid, post } from "./plaid-link";

const FIELD =
  "h-12 border border-[var(--landing-dot)] bg-transparent px-4 text-base text-[var(--landing-hi)] focus-visible:outline-2 focus-visible:outline-[var(--landing-hi)]";

const BOX = "flex items-start gap-3 text-sm";

// What the person is told, as opposed to a fault of ours.
class Told extends Error {}

// Before the page's script runs, a box ticked or a number typed would be forgotten: the fields wait.
const useReady = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

// The number, the two boxes and the bank link. The button waits for a valid number and both ticks,
// and a press saves them before a link token is asked for, so consent always comes first. Someone
// whose bank is already linked only has the consents to give.
export function JoinForm({ bankLinked }: { bankLinked: boolean }) {
  const router = useRouter();
  const ready = useReady();
  const [phone, setPhone] = useState("");
  const [leftPhone, setLeftPhone] = useState(false);
  const [contact, setContact] = useState(false);
  const [texts, setTexts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const validPhone = normalizeUsPhone(phone) !== null;
  const complete = validPhone && contact && texts;
  const badPhone = leftPhone && phone.trim() !== "" && !validPhone;

  function stop(words: string) {
    setError(words);
    setBusy(false);
  }

  function linkFailed(words: string) {
    sendEvent("link_failed");
    stop(words);
  }

  async function press() {
    setBusy(true);
    setError(null);
    try {
      const saved = await post("/api/join/consent", {
        phone,
        contact,
        texts,
        wording: SHOWN_WORDING,
      });
      if (!saved.ok) throw new Told(saved.body.error ?? "That didn't save. Please try again.");
      if (bankLinked) return setDone(true);
      const token = await post("/api/plaid/link-token", {});
      if (token.body.code === LINKING_FULL_CODE) return stop(LINKING_FULL_WORDS);
      if (!token.ok) throw new Told(token.body.error ?? "Couldn't start linking.");
      const Plaid = await loadPlaid();
      Plaid.create({
        token: token.body.linkToken!,
        onSuccess: async (publicToken, metadata) => {
          try {
            const linked = await post("/api/plaid/exchange", {
              publicToken,
              institutionName: metadata.institution?.name ?? null,
            });
            if (linked.body.code === LINKING_FULL_CODE) return stop(LINKING_FULL_WORDS);
            if (!linked.ok) {
              // "Already linked" among them: the page then offers to finish without linking.
              router.refresh();
              return linkFailed(linked.body.error ?? "Linking didn't finish. Please try again.");
            }
            sendEvent("join_bank_linked");
            setDone(true);
          } catch {
            linkFailed("Linking didn't finish. Check your connection and try again.");
          }
        },
        onExit: (exitError) => {
          if (exitError) sendEvent("link_failed");
          setBusy(false);
        },
      }).open();
    } catch (e) {
      const words =
        e instanceof Told ? e.message : "That didn't work. Check your connection and try again.";
      stop(words);
    }
  }

  if (done) return <Done />;

  return (
    <div data-join-state="form" className="flex flex-col gap-6">
      <fieldset disabled={!ready || busy} className="flex min-w-0 flex-col gap-6">
        {/* The number: this label and input, and "phone" in what's sent, are all there is to it. */}
        <div className="flex flex-col gap-2">
          <label htmlFor="join-phone" className="text-sm font-medium text-[var(--landing-hi)]">
            Mobile number (US)
          </label>
          <input
            id="join-phone"
            name="phone"
            data-private
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="(650) 555-0123"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onBlur={() => setLeftPhone(true)}
            aria-invalid={badPhone || undefined}
            aria-describedby="join-phone-hint"
            className={FIELD}
          />
          {/* Always one line, so nothing below moves under a finger as the field is left. */}
          <p
            id="join-phone-hint"
            className={badPhone ? "text-sm font-semibold text-[var(--landing-hi)]" : QUIET}
          >
            {badPhone ? JOIN_PHONE_WORDS : "Where Jane texts you."}
          </p>
        </div>

        <label className={BOX}>
          <input
            type="checkbox"
            name="contact"
            checked={contact}
            onChange={(e) => setContact(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--landing-hi)]"
          />
          <span>{JOIN_BOXES.contact}</span>
        </label>

        <div className="flex flex-col gap-2">
          <label className={BOX}>
            <input
              type="checkbox"
              name="texts"
              checked={texts}
              onChange={(e) => setTexts(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--landing-hi)]"
            />
            <span>{JOIN_BOXES.texts}</span>
          </label>
          {/* In a new tab, so reading them doesn't empty the form. */}
          <p className="pl-8 text-sm">
            <Link href="/terms" target="_blank" className={LINK}>
              Terms
            </Link>{" "}
            ·{" "}
            <Link href="/privacy" target="_blank" className={LINK}>
              Privacy Policy
            </Link>
          </p>
        </div>
      </fieldset>

      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={press}
          disabled={!ready || !complete || busy}
          aria-describedby="join-note"
          className={BUTTON}
        >
          <Bracketed>
            {busy ? "Opening…" : bankLinked ? "Finish sign-up" : "Link your bank"}
          </Bracketed>
        </button>
        <p id="join-note" className={QUIET}>
          {!complete && "Add your number and tick both boxes first. "}
          {bankLinked
            ? "Your bank is already linked."
            : "Read-only, through Plaid: you sign in to your bank in Plaid's window."}
        </p>
        {error && (
          <p
            role="alert"
            className="border-2 border-[var(--landing-hi)] px-3 py-2 text-sm font-semibold text-[var(--landing-hi)]"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
