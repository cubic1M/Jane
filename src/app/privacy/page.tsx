import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { ACTIVITY_DISCLOSURE } from "@/config/activity";
import { JOIN_BOXES } from "@/config/join";
import { COMPANY_NAME, contactEmail } from "@/config/legal";
import { ROBINHOOD_NAME, robinhoodOffered } from "@/config/robinhood";
import { STATEMENT_TRIAL_CHAT_ANSWERS, TRIAL_DELETED_WITHIN_HOURS } from "@/config/statement-trial";
import { TRIAL_HOURS } from "@/config/trial";
import { SIGN_IN_LINK_HOURS } from "@/lib/email";
import { JOIN_TICKET_MINUTES } from "@/lib/join/ticket";
import { retentionPolicy } from "@/lib/retention";

export const metadata = { title: `Privacy Policy | ${COMPANY_NAME}` };

// The closed beta's privacy policy (a draft for counsel; the claims to check are in
// docs/legal/README.md). Written from what the code does today, not from the spec: keep it in
// step with src/app/terms/page.tsx. The retention list comes from src/config/retention.ts, so
// the two can't disagree.
export default function PrivacyPage() {
  // Said only while the connection is on (docs/setup/robinhood.md).
  const robinhood = robinhoodOffered();
  return (
    <LegalPage title="Privacy Policy">
      <p>
        Jane, run by {COMPANY_NAME} (&quot;we&quot;), reads your bank accounts to find money
        you&apos;re losing and to answer your questions about your own money. This page says what we
        collect, who else sees it, how long we keep it, and how to delete it.
      </p>

      <h2>In short</h2>
      <ul>
        <li>Jane reads your banks, read-only. It can never move money.</li>
        <li>We don&apos;t sell your data, and we don&apos;t use it for advertising.</li>
        <li>For your real accounts, Jane doesn&apos;t give financial advice.</li>
        <li>
          You can delete everything, in one step, at any time. Our database provider&apos;s restore
          history can hold deleted data for up to a day after that.
        </li>
      </ul>

      <h2>What we collect</h2>
      <ul>
        <li>
          Your email address and, if your account is first made with Google, your name and the
          address of your Google profile picture.
        </li>
        <li>
          If you join on our sign-up page, when it&apos;s offered: your mobile number and the two
          boxes you tick there (see &quot;Your mobile number and text messages&quot;).
        </li>
        <li>
          From the banks you link, through Plaid and read-only: account names and types, the last
          four digits of account numbers, balances and transactions. If your bank shares them, also
          loan and card details (such as rates and payments) and, once Jane turns investment
          accounts on, investment holdings and their trades.
        </li>
        {robinhood && (
          <li>
            If you connect {ROBINHOOD_NAME}, read-only, on its own sign-in page: your accounts&apos;
            types, balances, what they hold and their filled orders. Robinhood&apos;s connection
            also sends full account numbers; Jane throws them away as they arrive, and never stores,
            shows or sends them on.
          </li>
        )}
        <li>
          CSV statements you upload. Each file is read once, in memory, and never stored as a file;
          we keep only the transactions read from it.
        </li>
        <li>
          What you tell Jane: your chat messages, your answers to its questions (like your tax
          filing status or your goals), and documents you choose to keep with Jane, such as an
          insurance policy or a receipt.
        </li>
        <li>
          How you use Jane: which pages and suggestions you open, your yes or no answers, and your
          settings. {ACTIVITY_DISCLOSURE} That means the pages you open, the buttons you press (with
          their words, numbers and email addresses taken out, so a button can name a company), which
          form fields you fill in and how long you stay, kept in our own database. For what you type
          we keep only that you typed and how many characters, never the words or numbers themselves
          (your chat messages and card answers are kept as above). Admins, sample-data trials and
          the demo bank are never recorded.
        </li>
        <li>
          During the closed beta: the invite code you signed up with, or that you came in through
          the sign-up page. If you join the waitlist, your email address; we send it nothing until a
          founder invites you.
        </li>
        <li>If you turn on notifications: the address your browser gives us to send them to.</li>
        <li>
          If you report a problem: what you write and the page you were on, nothing else. The
          founders read it, and it&apos;s deleted with your account.
        </li>
        <li>
          For security: when you sign in or out, change two-factor, link or disconnect a bank,
          download your data or delete your account, we record the time, your IP address, your
          browser and roughly where it is (city and country). You can see your own on the Security
          page.
        </li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>
          To find subscriptions, fees, idle cash, insurance costs and interest, and to explain them.
        </li>
        <li>To answer what you ask Jane in the chat.</li>
        <li>
          To show you the steps and draft messages for a change you decide to make. For your real
          accounts you make the change yourself: Jane doesn&apos;t contact companies for you.
        </li>
        <li>
          To send the emails you ask for: sign-in links, and summaries, reminders and alerts you can
          turn off.
        </li>
        <li>
          To run the beta and improve Jane: the founders look at counts and trends, and during the
          beta at how each person moves through the app, to find what&apos;s confusing.
        </li>
      </ul>

      <h2>Your mobile number and text messages</h2>
      <ul>
        <li>
          The sign-up page, when it&apos;s offered, asks for a US mobile number and two ticked
          boxes. The number is stored with the permission for texts only, so that Jane can text you
          there once it sends texts.
        </li>
        <li>
          Jane doesn&apos;t send text messages yet. When it does, it will text only a person who
          ticked the texts box, at the number they gave. Message frequency will vary, message and
          data rates may apply, and you&apos;ll be able to reply STOP to stop them, or HELP for
          help.
        </li>
        <li>
          Your mobile number and your consent to texts are not sold, or shared with others for their
          marketing. Jane never asks for a password, a login code or a PIN by text.
        </li>
        <li>
          The two boxes say:
          <ul>
            <li>“{JOIN_BOXES.contact}”</li>
            <li>“{JOIN_BOXES.texts}”</li>
          </ul>
        </li>
        <li>
          Each time you save them we keep, for each box, the words you saw, their version, the time,
          and the IP address and browser it came from. A new save replaces the one before. The older
          record is marked as ended and kept, with its number.
        </li>
        <li>
          You can change your number on the sign-up page: press &quot;Change number&quot; and tick
          both boxes again. There&apos;s no button yet to withdraw a permission. To withdraw one,
          write to us at {contactEmail()}, or delete your account.
        </li>
        <li>All of this is in Download my data, and is deleted when you delete your account.</li>
      </ul>

      <h2>What Jane remembers about you</h2>
      <ul>
        <li>
          Jane builds a picture of you so its answers fit: things like whether you rent, when
          you&apos;re paid, your main bank, your goals and how you like to do things. It learns
          these from your statements, your answers, what you say in the chat and what you do with
          its suggestions, and keeps each one with where it came from and how sure it is.
        </li>
        <li>
          Every chat message and answer is kept with your account. Each time you sign in the chat
          starts empty: older conversations aren&apos;t shown, but what Jane learned from them is
          still used.
        </li>
        <li>
          What Jane remembers about you never includes your health, religion, politics, sexual
          orientation, ethnicity or immigration status, even when your transactions or your words
          hint at it. Your transactions, chats, documents and tax tags can still show those things
          (a medical bill, for example), and are kept as this page says.
        </li>
        <li>
          Signed in, Settings has{" "}
          <Link href="/settings/memory" className="underline">
            What Jane knows about you
          </Link>
          : every fact, where it came from and how sure Jane is. You can correct or forget any of
          them, or delete all of Jane&apos;s memory and your stored chat at once. All of it is in
          Download my data, and goes when you delete your account or a trial ends.
        </li>
      </ul>

      <h2>Who else sees it</h2>
      <ul>
        <li>
          <strong>Plaid</strong> connects your bank, read-only. Jane asks Plaid only for
          transactions, and for loan and card details where your bank shares them (investment
          details too, once Jane turns investment accounts on); never for anything that moves money.
          Plaid&apos;s own privacy policy covers what Plaid does with your data.
        </li>
        {robinhood && (
          <li>
            <strong>{ROBINHOOD_NAME}</strong> runs the connection if you make one, and you sign in
            on its own page. Jane only ever asks it to read. It has one kind of permission, which
            also lets a connection trade in an agent account if you open one; Jane never uses that
            and doesn&apos;t need that account. Robinhood&apos;s own privacy policy covers what it
            does with your data.
          </li>
        )}
        <li>
          <strong>Anthropic</strong> makes Claude, the AI model that writes Jane&apos;s answers and
          explanations. What it receives:
          <ul>
            <li>
              In the chat: your message, your recent messages and Jane&apos;s answers, what Jane
              remembers about you (above), and the parts of your data the answer needs, such as
              balances, amounts, dates, categories and cleaned-up merchant names.
            </li>
            <li>
              For the text on Jane&apos;s cards, the monthly check-in and the weekly review: the
              figures and facts behind each one, which can include the description your bank wrote
              on a transaction and your employer&apos;s name. The weekly review runs without you
              opening the chat.
            </li>
            <li>
              When you upload a document for Jane to read (a policy, a tax notice, a tax return):
              that file, to pull out its key facts.
            </li>
            <li>
              To tell whether a charge is a subscription: the merchant&apos;s cleaned-up name only.
            </li>
            <li>
              To put a category on a transaction your bank or file didn&apos;t label: its
              description.
            </li>
            <li>
              When we check on a problem with the service: recent error reports, with personal
              details taken out.
            </li>
          </ul>
          {robinhood &&
            "If you connect Robinhood, it can receive your balances and the names and symbols of what you hold, never your account numbers or that connection. "}
          It never receives your password, your bank sign-in or your Plaid connection. When you
          chat, it can receive the description your bank wrote on a transaction, which can include
          the name of a person or company, or part of a reference number.
        </li>
        <li>
          <strong>Resend</strong> delivers our emails, so it receives your email address and each
          email&apos;s contents.
        </li>
        <li>
          <strong>PostHog</strong>, when we have it switched on, receives product analytics from our
          servers: the names of actions taken in Jane (like &quot;opened a suggestion&quot;),
          sometimes with a figure such as an amount saved, keyed by a random account id. Never your
          email, your account details or your transactions.
        </li>
        <li>
          <strong>Google</strong>, if you choose to sign in with Google: it tells us your email
          address and that it has checked it, your name, the address of your profile picture and an
          id for your Google account, and it knows you signed in to Jane. We keep that id with your
          account and, when the account is first made this way, your email address, name and picture
          address. We don&apos;t keep the access tokens Google sends, and we never see your Google
          password.
        </li>
        <li>
          <strong>Sentry</strong>, when we have it switched on, receives server errors: the kind of
          error, code locations and a page path with ids taken out. Never who you are.
        </li>
        <li>
          <strong>Your browser&apos;s push service</strong> (from Google, Apple or Mozilla, say)
          carries notifications if you turn them on.
        </li>
        <li>
          <strong>Service providers</strong> that run Jane for us: hosting (Vercel), our database,
          and payments (Stripe) if you choose to pay.
        </li>
        <li>
          <strong>Alpaca</strong>, when we have it switched on, gives us market prices for the
          investments pages. We ask by ticker symbol and dates, with nothing that says who you are.
        </li>
      </ul>

      <h2>How we protect it</h2>
      <ul>
        <li>Plaid connection tokens are encrypted (AES-256-GCM) and never shown or logged.</li>
        {robinhood && (
          <li>
            Robinhood connection tokens are encrypted the same way, and never shown or logged.
          </li>
        )}
        <li>Documents you upload are encrypted (AES-256-GCM), and only you can open them.</li>
        <li>
          Each person&apos;s data is read for that person. A few jobs work across everyone, such as
          counting which kinds of suggestion people act on, and keep no one&apos;s details from it.
        </li>
        <li>
          Team access needs a second sign-in factor, and team pages that show your data are logged.
          The copy of your data you can download in Settings lists those views. A problem report you
          send is read by the team and isn&apos;t listed there, and direct database access for
          maintenance isn&apos;t logged by the app.
        </li>
        <li>Error logs have email addresses, card and account numbers, and tokens removed.</li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          Your account data (transactions, balances, chats, answers and documents) stays until you
          delete it, or delete your account.
        </li>
        <li>
          Your mobile number and the record of the boxes you ticked on the sign-up page, earlier
          ones included, stay until you delete your account.
        </li>
        <li>Disconnecting a bank deletes the transactions we read from it.</li>
        {robinhood && (
          <li>
            Disconnecting Robinhood deletes Jane&apos;s access and everything read through it, as
            does a long time without using Jane, after an email first. Robinhood gives Jane no way
            to end the connection on its side, so ask Robinhood if you want it removed there too.
          </li>
        )}
        {retentionPolicy().map((line) => (
          <li key={line}>{line}</li>
        ))}
        <li>
          Trying Jane with sample data makes a made-up person, deleted after {TRIAL_HOURS} hours
          with everything done with them. Trials are never emailed and never counted in our
          analytics.
        </li>
        <li>
          Trying Jane with your own statement makes a temporary person for you. Everything read from
          your statement and everything done with it is deleted when you press Start over, sign out,
          or start again in the same browser, and otherwise within {TRIAL_DELETED_WITHIN_HOURS}{" "}
          hours.
        </li>
      </ul>

      <h2>Trying Jane with your own statement</h2>
      <p>
        When it&apos;s offered, you can upload a bank statement from the home page, with no email
        and no account. This is your real data, so here is what happens to it.
      </p>
      <ul>
        <li>
          The file is read once, in memory, and never stored as a file. We keep what&apos;s read
          from it, such as transactions, balances and the file&apos;s name, and what you do with it,
          such as your answers and chat messages, in a temporary person made for this try. Nothing
          is reused: each start makes a new one.
        </li>
        <li>
          Your browser holds a sign-in cookie for that person until the browser closes, and for{" "}
          {TRIAL_HOURS} hours at most. Some browsers keep it when they reopen where you left off.
          Anyone using this browser in that time can see what you uploaded, so press Start over when
          you&apos;re done, especially on a shared computer.
        </li>
        <li>
          No team page shows your statement or your chat. The deletion in &quot;How long we keep
          it&quot; removes all of it from the live database. Our database provider&apos;s restore
          history can hold deleted data for up to a day after that. What stays, for the security
          log&apos;s period listed above, is a record that a try started and was deleted, with a
          random id, the times and the version of the Terms you agreed to, and nothing from your
          statement. Request counters that stop abuse keep only a scrambled form of your IP address
          and of your sign-in cookie, for about a day. Anything a background step is writing at the
          moment you delete goes at the next daily clean-up, and holds only the random id and
          counts.
        </li>
        <li>
          Reading your statement doesn&apos;t use Anthropic. If you type to Jane in the chat, what
          &quot;In the chat&quot; lists above goes to Anthropic, for up to{" "}
          {STATEMENT_TRIAL_CHAT_ANSWERS} written answers. When those run out, or when many people
          are trying Jane on one day, Jane answers from your data without it. Starting over
          can&apos;t call back what was already sent for an answer; Anthropic&apos;s own terms cover
          what it keeps.
        </li>
        <li>
          We never email you, never contact any company for you, and don&apos;t count this try in
          our analytics or activity records. We do keep daily totals of how tries went, such as how
          many started, finished or failed. Those are counts only, with no id and nothing from your
          statement, and they stay. You can&apos;t link a bank in a temporary try.
        </li>
        <li>
          If you tell us what Jane got wrong or report a problem during a try, we keep your words
          and the page, with no link to you, and they stay after your try is deleted. So leave out
          names and account numbers; we remove what looks like an email address or a long number.
        </li>
      </ul>

      <h2>Deleting your data</h2>
      <p>
        In Settings, &quot;Delete all my data&quot; does it in one step. Jane first disconnects
        every bank at Plaid{robinhood && " and deletes its Robinhood access"}, then deletes your
        account and everything in it: transactions, balances, chats, answers, documents,
        notifications, and your mobile number and sign-up permissions. If Plaid can&apos;t be
        reached, nothing is deleted and you can try again. Afterwards you see a page confirming your
        data is deleted. A record that the deletion happened, with ids, the time and the IP address
        and browser it came from, stays in our security log for the period listed above, along with
        the record of which banks you linked and your sign-ins, two-factor changes and downloads,
        with the time, IP address, browser and rough location of each. Companies that work for us
        (listed above) keep what they already received for their own retention periods, and
        PostHog&apos;s product analytics stay under your id, with no name or email, after your
        account is gone. You can download a copy of your data in Settings first.
      </p>

      <h2>Cookies and your browser</h2>
      <ul>
        <li>A sign-in cookie keeps you signed in. Signing out ends it.</li>
        <li>
          While you sign up, two short cookies (15 minutes) remember your invite code and that you
          agreed to these terms.
        </li>
        <li>
          The sign-up page, when it&apos;s offered, has two of its own. If you use its Google
          button, one ({JOIN_TICKET_MINUTES} minutes) records that the sign-in started there. If you
          ask it for a link by email, one ({SIGN_IN_LINK_HOURS} hour) holds the address you typed,
          so the next page can show it to you.
        </li>
        <li>
          A random id cookie (kept for a year) lets us count visits, including before you have an
          account. It holds no personal details.
        </li>
        <li>
          During the beta, a random visit id, kept in the browser tab until you close it, groups the
          pages you open in one visit. It holds no personal details.
        </li>
        <li>
          Your browser also remembers small display choices, like whether the chat panel is open.
          These stay on your device.
        </li>
      </ul>
      <p>We don&apos;t use advertising cookies or tracking pixels.</p>

      <h2>Email</h2>
      <p>
        Summary and reminder emails can be turned off in Settings, or with one click from the email.
        We note when you click a link in our emails. Before disconnecting banks you haven&apos;t
        used for a while, we email you first.
      </p>

      <h2>Contact</h2>
      <p>Questions, or a request about your data: {contactEmail()}.</p>
    </LegalPage>
  );
}
