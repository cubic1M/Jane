// The end of the sign-up page.
export function Done() {
  return (
    <section role="status" data-join-state="done" className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold text-[var(--landing-hi)]">You&apos;re in</h2>
      <p>Jane is reading your accounts and will text you what it finds.</p>
    </section>
  );
}
