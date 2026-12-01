import { onSampleDataOnly } from "@/lib/concierge-mode";
import { listRecordFacts, type RecordFactRow } from "@/lib/record/list";
import { todayOf } from "@/lib/today";
import { ContactFact, ForgetRecordFact } from "./record-forms";

// "Names and emails for filling in" on What Jane knows: what Jane keeps to fill in a letter or
// form for the person (src/lib/record/), about them and about each company and bank by the name they
// know it by. Each fact says where it came from and can be forgotten; the person's own name and
// email for letters are typed here. A sample person sees sample values and nothing is saved.

const MUTED = "text-sm text-zinc-600 dark:text-zinc-400";

type Person = { id: string; name?: string | null; email?: string | null };

export async function RecordSection({ user }: { user: Person }) {
  const sample = await onSampleDataOnly(user.id);
  const today = await todayOf(user.id);
  const facts: RecordFactRow[] = sample ? [] : await listRecordFacts(user.id, today);
  const mine = (key: string) => facts.find((f) => f.key === key);
  const name = mine("contact.full_name");
  const email = mine("contact.email");
  const others = facts.filter((f) => f.about !== null);

  const sampleName = user.name?.trim() || "Sample Person";
  const sampleEmail = user.email?.trim() || "sample@example.com";

  return (
    <section
      aria-labelledby="record-facts"
      data-record-section
      className="flex flex-col gap-6 border-t border-zinc-200 pt-6 dark:border-zinc-800"
    >
      <div className="flex flex-col gap-1">
        <h2 id="record-facts" className="text-xl font-semibold">
          Names and emails for filling in
        </h2>
        <p className={MUTED}>
          Jane uses these to fill in a letter or form for you. It never sends anything itself.
        </p>
        {sample && <p className={MUTED}>Sample data: nothing here is saved.</p>}
      </div>

      <div className="flex flex-col gap-5">
        {(
          [
            { fact: "name", label: "My name", type: "text", row: name, sample: sampleName },
            {
              fact: "email",
              label: "My email for letters",
              type: "email",
              row: email,
              sample: sampleEmail,
            },
          ] as const
        ).map(({ fact, label, type, row, sample: sampleValue }) => (
          <div
            key={fact}
            data-record-fact={fact === "name" ? "contact.full_name" : "contact.email"}
          >
            <ContactFact
              fact={fact}
              label={label}
              type={type}
              current={row?.value ?? (sample ? sampleValue : "")}
            />
            <div className="flex flex-wrap items-center gap-x-4 pt-1">
              <p className={MUTED}>
                {row ? row.from : sample ? "Sample value" : "Not told yet"}
                {row?.checkIt && ": check it"}
              </p>
              {row && <ForgetRecordFact factId={row.id} label={label} />}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-2 pt-2">
        <h3 className="text-base font-semibold">About companies and banks</h3>
        {others.length === 0 ? (
          <p className={MUTED}>
            Nothing yet. When you give Jane a name or an email for a company or bank, it is kept
            here.
          </p>
        ) : (
          <ul aria-label="What Jane keeps about companies and banks" className="flex flex-col">
            {others.map((fact) => (
              <li
                key={fact.id}
                data-record-fact={fact.key}
                className="flex flex-col gap-1 border-b border-zinc-200 py-3 last:border-b-0 dark:border-zinc-800"
              >
                <span className="font-medium [overflow-wrap:anywhere]">
                  {fact.about}: {fact.label}
                </span>
                <span className="[overflow-wrap:anywhere]">{fact.value}</span>
                <p className={MUTED}>
                  {fact.from}
                  {fact.checkIt && ": check it"}
                </p>
                <ForgetRecordFact factId={fact.id} label={`${fact.about}, ${fact.label}`} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
