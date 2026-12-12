import { createHash } from "node:crypto";
import { LETTER_VERSION } from "@/config/letter";
import { longDay } from "@/lib/bills/report";

// The permission letter's words: a fixed template in code, filled by code only (no AI call anywhere
// near it). A change to the words is a new LETTER_VERSION (src/config/letter.ts). The account number
// is the token {ACCOUNT} in everything stored; it is filled in only to show the owner the letter and to
// work out the hash of what they signed.

export const ACCOUNT_TOKEN = "{ACCOUNT}";

// The one sentence about codes that may be in the letter. Every other place a form, a column or a
// sentence could ask for such a thing is refused by a test (src/lib/letters/no-codes.test.ts).
export const NEVER_ASKS_SENTENCE = "Jane never asks for or gives a password, PIN or security code.";

export type AgentDetails = { legalName: string; address: string; phone: string; email: string };

export type LetterFields = {
  signerName: string;
  signerTitle: string;
  businessName: string;
  businessAddress: string;
  vendorName: string;
  last4: string;
  serviceAddress: string | null;
  phone: string;
  email: string;
  // The day it starts (the person's own day) and the last day it counts: both "YYYY-MM-DD".
  signedOn: string;
  lastDay: string;
  agent: AgentDetails;
  // What the signer typed under the letter; "" while they are only reading it.
  signature: string;
};

// Jane's own details, only those that are set.
function agentLine(agent: AgentDetails): string | null {
  const parts = [agent.legalName, agent.address, agent.phone, agent.email].filter((p) => p !== "");
  return parts.length === 0 ? null : `Jane's details: ${parts.join("; ")}.`;
}

export function letterText(f: LetterFields): string {
  const company = f.agent.legalName === "" ? "" : `, a service of ${f.agent.legalName},`;
  const where = f.serviceAddress ? `, service address ${f.serviceAddress}` : "";
  const business = f.businessName;
  const paragraphs = [
    "PERMISSION LETTER",
    `I, ${f.signerName}, ${f.signerTitle} of ${business} (${f.businessAddress}), give Jane${company} permission to speak for ${business} to ${f.vendorName} about this one account: account number ${ACCOUNT_TOKEN}, ending ${f.last4}${where}.`,
    agentLine(f.agent),
    "Jane may: discuss the account; ask for and receive its billing and contract details, and copies of its invoices, service records and contract; ask for credits, corrections and lower prices.",
    `Jane may not, without ${business}'s own separate yes each time: accept an offer, change or cancel service, sign a contract, or make or move a payment. ${NEVER_ASKS_SENTENCE}`,
    `This letter does not stop ${business} from acting for itself, and ${business} stays responsible for the account.`,
    `This permission starts on ${longDay(f.signedOn)} and ends at the end of ${longDay(f.lastDay)}, or sooner when I end it in Jane. ${f.vendorName} may confirm it with me by phone at ${f.phone} or by email at ${f.email}.`,
    `I am authorised to sign for ${business}. I agree to sign electronically. By typing my name I sign this letter.`,
    `Signed: ${f.signature === "" ? "____________" : f.signature}, ${longDay(f.signedOn)}.`,
  ];
  return paragraphs.filter((p): p is string => p !== null).join("\n\n");
}

// The text with the account number where its token stood. For the screen and the hash only.
export const fillAccount = (text: string, accountNumber: string): string =>
  text.split(ACCOUNT_TOKEN).join(accountNumber);

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export { LETTER_VERSION };
