import { showUsPhone } from "@/lib/join/phone";
import { Bracketed } from "./bracketed";
import { SECOND_BUTTON } from "./look";
import { SignedInAs } from "./signed-in-as";

type Props = {
  // The number on record: shown to the person it belongs to, here and nowhere else.
  phone: string;
  email: string;
  ready: boolean;
  onChange: () => void;
};

// The end of the sign-up page, with the ways back: another number, or another account.
export function Done({ phone, email, ready, onChange }: Props) {
  return (
    <section data-join-state="done" className="flex flex-col gap-6">
      <div role="status" className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold text-[var(--landing-hi)]">You&apos;re in</h2>
        <p>Jane is reading your accounts and will text you what it finds.</p>
      </div>
      <div className="flex flex-col gap-3">
        <p>
          Your number for texts:{" "}
          <span data-private className="font-semibold whitespace-nowrap text-[var(--landing-hi)]">
            {showUsPhone(phone)}
          </span>
        </p>
        <button type="button" onClick={onChange} disabled={!ready} className={SECOND_BUTTON}>
          <Bracketed>Change number</Bracketed>
        </button>
      </div>
      <SignedInAs email={email} />
    </section>
  );
}
