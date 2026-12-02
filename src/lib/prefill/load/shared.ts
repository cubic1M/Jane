import type { Context } from "@/lib/prefill/types";
import type { RecordSubject } from "@/lib/record/subject";

// What a loader gives back: the context the filler reads, and who the sheet is about in the record
// (null when nothing can be kept about it). `aboutName` is the company or bank name the person knows
// it by, for the sensitive-category check and the page's heading.
export type Loaded = {
  context: Context;
  subject: RecordSubject | null;
  aboutName: string | null;
};

export type Json = Record<string, unknown>;
export const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;
export const wholeCents = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;
export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
