import type { DeskId, DeskSheet } from "../desk";
import { cornerstone } from "./cornerstone";
import { harbor } from "./harbor";
import { lakeline } from "./lakeline";
import { northgate } from "./northgate";
import { pioneer } from "./pioneer";
import { summit } from "./summit";

// A reply that says exactly what the one before did would be read as the same message delivered
// twice, so every reply carries its own ticket number, as a real desk's would.
const numbered = (sheet: DeskSheet): DeskSheet => ({
  ...sheet,
  reply: (input) => `${sheet.reply(input)} Ticket ${input.said.length}.`,
});

export const DESKS: Record<DeskId, DeskSheet> = {
  harbor: numbered(harbor),
  summit: numbered(summit),
  lakeline: numbered(lakeline),
  cornerstone: numbered(cornerstone),
  pioneer: numbered(pioneer),
  northgate: numbered(northgate),
};

export const DESK_IDS = Object.keys(DESKS) as DeskId[];

export const isDeskId = (value: unknown): value is DeskId =>
  typeof value === "string" && Object.hasOwn(DESKS, value);
