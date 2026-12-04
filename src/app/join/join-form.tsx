"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { JOIN_BOXES } from "@/config/join";
import { LINKING_FULL_CODE, LINKING_FULL_WORDS } from "@/config/plaid-items";
import { sendEvent } from "@/lib/analytics-client";
import { normalizeUsPhone, showUsPhone } from "@/lib/join/phone";
import {
  JOIN_BOXES_MISSING,
  JOIN_PHONE_MISSING,
  JOIN_PHONE_WORDS,
  SHOWN_WORDING,
} from "@/lib/join/request";
import { Bracketed } from "./bracketed";
import { Done } from "./done";
import { BUTTON, FIELD, FIELD_ERROR, LINK, QUIET } from "./look";
import { loadPlaid, post, savedState } from "./plaid-link";
import { SignedInAs } from "./signed-in-as";
import { TermsLine } from "./terms-line";

const BOX = "flex items-start gap-3 text-sm";
const NO_ANSWER = "That didn't work. Check your connection and try again.";

// What the person is told, as opposed to a fault of ours.
class Told extends Error {}

// Before the page's script runs, a box ticked or a number typed would be forgotten: the fields wait.
const useReady = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

type Props = {
  email: string;
  // The number already on record, if any: this person's own.
  savedPhone: string | null;
  bankLinked: boolean;
  finished: boolean;
};

// The number, the two boxes and the bank link, then the end screen. Nothing is sent without a valid
// number and both ticks: a press says under each field what is missing. A full press saves them
// before a link token is asked for, so consent always comes first. Someone whose bank is already
// linked only has the consents to give: that is also how a number is changed from the end screen,
// with both boxes ticked afresh.
export function JoinForm({ email, savedPhone, bankLinked, finished }: Props) {
  const router = useRouter();
  const ready = useReady();
  const [phone, setPhone] = useState(savedPhone ? showUsPhone(savedPhone) : "");
  const [leftPhone, setLeftPhone] = useState(false);
  const [contact, setContact] = useState(false);
  const [texts, setTexts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(finished);
  // The number on record, and whether the end screen sent them back here to change it.
  const [recorded, setRecorded] = useState(savedPhone);
  const [changing, setChanging] = useState(false);
  // A change that failed with no way to say which number the server holds.
  const [unsure, setUnsure] = useState(false);
  // The form was sent with something missing: from then on each such field says so until put right.
  const [asked, setAsked] = useState(false);
  // Back from the end screen the bank is linked, whatever the page first loaded with.
  const linked = bankLinked || changing;

  const validPhone = normalizeUsPhone(phone) !== null;
  const complete = validPhone && contact && texts;
  const noPhone = phone.trim() === "";
  const phoneProblem =
    validPhone || !(asked || (leftPhone && !noPhone))
      ? null
      : noPhone
        ? JOIN_PHONE_MISSING
        : JOIN_PHONE_WORDS;
  const boxesProblem = asked && !(contact && texts) ? JOIN_BOXES_MISSING : null;
  const boxState = (ticked: boolean) =>
    boxesProblem && !ticked ? { "aria-invalid": true, "aria-describedby": "join-boxes-error" } : {};

  function stop(words: string) {
    setError(words);
    setBusy(false);
  }

  // The server refuses with a 4xx before it writes anything. Anything else (no answer, a 5xx) may
  // have saved, or may yet. Changing a number, the page then shows a number as saved only if it is
  // the one just sent and the server says it holds it: otherwise nobody can say which will be held.
  async function saveFailed(words: string, status: number | null) {
    if (!changing || (status !== null && status >= 400 && status < 500)) return stop(words);
    const stored = await savedState().catch(() => null);
    if (stored?.finished && stored.phone === normalizeUsPhone(phone)) {
      setRecorded(stored.phone);
      return finish();
    }
    setUnsure(true);
    stop(`${words} Reload the page to see what's saved.`);
  }

  function finish() {
    setUnsure(false);
    setDone(true);
    setChanging(false);
    setBusy(false);
  }

  // From the end screen: the number filled in, both boxes to tick again.
  function change() {
    setPhone(recorded ? showUsPhone(recorded) : "");
    setLeftPhone(false);
    setContact(false);
    setTexts(false);
    setError(null);
    setUnsure(false);
    setAsked(false);
    setDone(false);
    setChanging(true);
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
        account: email,
      }).catch(() => null);
      if (!saved?.ok) {
        return await saveFailed(
          saved ? (saved.body.error ?? "That didn't save. Please try again.") : NO_ANSWER,
          saved?.status ?? null,
        );
      }
      setRecorded(normalizeUsPhone(phone));
      if (linked) return finish();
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
            finish();
          } catch {
            linkFailed("Linking didn't finish. Check your connection and try again.");
          }
        },
        // Closed by the person: nothing to say. An error (a stale token among them) is said.
        onExit: (exitError) => {
          if (exitError) return linkFailed("Linking didn't finish. Please try again.");
          setBusy(false);
        },
      }).open();
    } catch (e) {
      stop(e instanceof Told ? e.message : NO_ANSWER);
    }
  }

  // The button, or Enter in the number field. With something missing, nothing is sent: the cursor
  // goes to the first field that needs it.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    if (complete) return press();
    setAsked(true);
    const first = !validPhone ? "phone" : !contact ? "contact" : "texts";
    (event.currentTarget.elements.namedItem(first) as HTMLElement).focus();
  }

  if (done && recorded) {
    return <Done phone={recorded} email={email} ready={ready} onChange={change} />;
  }

  return (
    <div data-join-state="form" className="flex flex-col gap-6">
      {changing && (
        <p className="font-semibold text-[var(--landing-hi)]">New number: tick both boxes again.</p>
      )}
      {/* "post": were the page's script ever missing, the number still couldn't land in an address. */}
      <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-6">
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
              aria-invalid={phoneProblem ? true : undefined}
              aria-describedby="join-phone-hint"
              className={FIELD}
            />
            {/* Always one line, so nothing below moves under a finger as the field is left. */}
            <p
              id="join-phone-hint"
              aria-live="polite"
              className={phoneProblem ? FIELD_ERROR : QUIET}
            >
              {phoneProblem ?? "Where Jane texts you."}
            </p>
          </div>

          <label className={BOX}>
            <input
              type="checkbox"
              name="contact"
              checked={contact}
              onChange={(e) => setContact(e.target.checked)}
              {...boxState(contact)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--landing-hi)]"
            />
            <span>{JOIN_BOXES.contact}</span>
          </label>

          <label className={BOX}>
            <input
              type="checkbox"
              name="texts"
              checked={texts}
              onChange={(e) => setTexts(e.target.checked)}
              {...boxState(texts)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--landing-hi)]"
            />
            <span>{JOIN_BOXES.texts}</span>
          </label>

          {boxesProblem && (
            <p id="join-boxes-error" role="alert" className={`${FIELD_ERROR} -mt-4`}>
              {boxesProblem}
            </p>
          )}

          <TermsLine />
        </fieldset>

        <div className="flex flex-col gap-3">
          <button
            type="submit"
            disabled={!ready || busy}
            aria-describedby="join-note"
            className={BUTTON}
          >
            <Bracketed>
              {busy ? "Opening…" : linked ? "Finish sign-up" : "Link your bank"}
            </Bracketed>
          </button>
          <p id="join-note" className={QUIET}>
            {!complete && !asked && "Add your number and tick both boxes first. "}
            {linked
              ? "Your bank is already linked."
              : "Read-only, through Plaid: you sign in to your bank in Plaid's window."}
          </p>
          {changing && !unsure && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setDone(true);
                setChanging(false);
              }}
              disabled={busy}
              className={`${LINK} min-h-11 self-start text-sm`}
            >
              Keep the old number
            </button>
          )}
          {error && (
            <p
              role="alert"
              className="border-2 border-[var(--landing-hi)] px-3 py-2 text-sm font-semibold text-[var(--landing-hi)]"
            >
              {error}
            </p>
          )}
        </div>
      </form>

      <SignedInAs email={email} />
    </div>
  );
}
