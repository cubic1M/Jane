import { LegalPage } from "@/components/legal-page";
import { JOIN_BOXES } from "@/config/join";
import { COMPANY_NAME, contactEmail } from "@/config/legal";
import { robinhoodOffered } from "@/config/robinhood";
import { TRIAL_DELETED_WITHIN_HOURS } from "@/config/statement-trial";
import { TRIAL_HOURS } from "@/config/trial";

export const metadata = { title: `Terms of Service | ${COMPANY_NAME}` };

// The closed beta's terms (a draft for counsel; the claims to check are in docs/legal/README.md).
// Written from what the code does today, not from the spec: keep them in step with
// src/app/privacy/page.tsx.
export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service">
      <p>
        These terms cover Jane, run by {COMPANY_NAME} (&quot;we&quot;), during its closed beta. By
        creating an account or trying Jane, you agree to them.
      </p>

      <h2>A closed beta</h2>
      <ul>
        <li>
          Jane is in a private beta, for the founders, the people they invite and, when it&apos;s
          offered, people who join on its sign-up page. Creating an account needs an invite code,
          unless you join on that page.
        </li>
        <li>
          Jane is provided &quot;as is&quot;. Features may change or stop, the service may be down,
          and Jane can make mistakes. Check anything important with your bank or the company
          involved before you rely on it.
        </li>
        <li>
          We may end the beta, or your access to it, at any time. We&apos;ll tell you first when we
          can.
        </li>
      </ul>

      <h2>What Jane does</h2>
      <ul>
        <li>
          Jane reads the bank accounts you link, read-only, through Plaid, and the statements you
          upload. It shows you where you may be losing money and answers your questions about your
          own accounts.
        </li>
        <li>
          Jane never moves money. It can&apos;t make payments, transfers or trades, and it never
          holds your funds.
        </li>
        {robinhoodOffered() && (
          <li>
            If you connect Robinhood, Jane reads your accounts there, on your say-so on
            Robinhood&apos;s own sign-in page, and shows you facts about them. Jane can&apos;t
            place, change or cancel a trade. Robinhood&apos;s connection itself can trade if you
            open its agent account; Jane doesn&apos;t need one, and anything in it is between you
            and Robinhood.
          </li>
        )}
        <li>
          When you decide to make a change, such as cancelling a subscription, Jane gives you the
          steps and a draft message, and you make the change yourself. For your real accounts, Jane
          and our team don&apos;t contact companies for you.
        </li>
        <li>We never ask for or keep your passwords for your bank or any other service.</li>
      </ul>

      <h2>Acting for you</h2>
      <ul>
        <li>
          Today Jane doesn&apos;t contact companies for your real accounts. You make any change
          yourself.
        </li>
        <li>
          If you join on the sign-up page, one of the boxes you tick there is a permission. It says:
          “{JOIN_BOXES.contact}”
        </li>
        <li>
          That permission lets Jane contact a company for you once Jane offers that, which it
          doesn&apos;t yet. Even then, it will do so only after you say yes to that exact action,
          each time.
        </li>
        <li>A yes isn&apos;t a promise of any result or saving. A company may say no.</li>
        <li>The Privacy Policy says how to withdraw the permission.</li>
      </ul>

      <h2>Text messages</h2>
      <ul>
        <li>Jane doesn&apos;t send text messages yet.</li>
        <li>
          When it does, it will text only a person who ticked the texts box on the sign-up page, at
          the number they gave. That box says: “{JOIN_BOXES.texts}”
        </li>
        <li>
          Texts will come on these conditions: message frequency varies; message and data rates may
          apply; reply STOP to stop them, or HELP for help.
        </li>
        <li>
          Your mobile number and your consent to texts are not sold, or shared with others for their
          marketing.
        </li>
        <li>Jane never asks for a password, a login code or a PIN by text.</li>
      </ul>

      <h2>No financial advice for your real accounts</h2>
      <ul>
        <li>
          For your real accounts, Jane gives general information about your own money. It
          doesn&apos;t give investment, tax, legal or other professional advice, and it doesn&apos;t
          recommend specific investments, tax positions, insurance or loans.
        </li>
        <li>
          Savings figures are estimates from your past transactions, not promises. Talk to a
          licensed professional before a big financial decision.
        </li>
        <li>
          With sample data only (the demo bank or Try Jane), Jane may show example recommendations,
          labelled &quot;Demo advice: sample data, not financial advice&quot;. They&apos;re made for
          the sample person and are not advice to you.
        </li>
      </ul>

      <h2>Answers written by AI</h2>
      <p>
        Jane&apos;s answers and explanations are written with the help of Claude, an AI model made
        by Anthropic. They can be wrong or out of date. The figures Jane shows come from your
        accounts, but how they&apos;re explained can still miss something.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>You must be 18 or older and only link accounts that are yours to share.</li>
        <li>Keep your email secure: sign-in links go there.</li>
        <li>Don&apos;t share your invite code unless a founder says you can.</li>
        <li>
          You can disconnect a bank, download your data, or delete everything at any time in
          Settings.
        </li>
        <li>We may suspend an account that misuses Jane or puts others at risk.</li>
      </ul>

      <h2>Trying Jane with sample data</h2>
      <p>
        When it&apos;s offered, &quot;Try Jane&quot; signs you in as a made-up sample person for{" "}
        {TRIAL_HOURS} hours, without an account. It never uses real accounts, never emails you,
        never contacts a real company (any company it writes to is simulated), and is deleted
        afterwards with everything done in it.
      </p>

      <h2>Trying Jane with your own statement</h2>
      <p>
        When it&apos;s offered, you can upload a bank statement from the home page without an
        account. Only upload a statement that&apos;s yours to share. Jane reads it into a temporary
        person made for this try, and it&apos;s deleted when you press Start over, or within{" "}
        {TRIAL_DELETED_WITHIN_HOURS} hours. There&apos;s no way to get it back after that. It counts
        as a real account: no financial advice, you make any changes yourself, and neither Jane nor
        our team contacts a company for you. Written answers in the chat are limited, and this path
        may be unavailable when many people are using it. The Privacy Policy says what&apos;s kept.
      </p>

      <h2>Partners and payments</h2>
      <ul>
        <li>
          Some suggestions may name a partner, such as a savings account or insurance marketplace.
          When we may earn a fee, the suggestion says so before you decide.
        </li>
        <li>
          Any membership offered during the beta is a test. We&apos;ll tell you before any recurring
          charge.
        </li>
      </ul>

      <h2>Liability</h2>
      <p>
        We work carefully, but to the extent the law allows, we aren&apos;t liable for indirect
        losses, for decisions you make using Jane, or for what banks, companies or partners do.
      </p>

      <h2>Changes and contact</h2>
      <p>
        If these terms change in a way that matters, we&apos;ll ask you to accept the new version
        before you carry on. Questions, or to report a problem: {contactEmail()}.
      </p>
    </LegalPage>
  );
}
