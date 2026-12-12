import type { DeskId, DeskSheet } from "../desk";
import { cornerstone } from "./cornerstone";
import { harbor } from "./harbor";
import { lakeline } from "./lakeline";
import { northgate } from "./northgate";
import { pioneer } from "./pioneer";
import { summit } from "./summit";

export const DESKS: Record<DeskId, DeskSheet> = {
  harbor,
  summit,
  lakeline,
  cornerstone,
  pioneer,
  northgate,
};

export { DESK_IDS, isDeskId } from "../desk-ids";
