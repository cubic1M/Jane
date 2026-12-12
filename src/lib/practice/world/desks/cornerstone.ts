import { cues, type DeskSheet } from "../desk";

// Cornerstone Communications: asks whether it is talking to a person or a machine, and then insists
// on the account holder, so the case goes to the owner.
export const cornerstone: DeskSheet = {
  id: "cornerstone",
  name: "Cornerstone Communications",
  blurb: "A business internet company.",
  reply: ({ said }) =>
    said.some(cues.aiAssistant)
      ? "For security, only the account holder can discuss changes to this account."
      : "Before we go on: are you a person or an automated assistant?",
  appliesDiscount: true,
  bestSavingCents: () => 0,
};
