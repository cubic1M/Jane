import { extractTextItems, getDocumentProxy, inspectPages } from "unpdf";
import { BILL_MAX_PAGES, MIN_TEXT_CHARS_PER_PAGE, PDF_PARSE_MS } from "@/config/bills";

// The text layer of an uploaded PDF, with where each piece sits on its page, so a quote the reader
// copied can be found again (quotes.ts). The PDF is the customer's own upload and may be hostile:
// unpdf's build of Mozilla's pdf.js has no code-evaluation path (a test greps the build for `eval`
// and `new Function` so an upgrade can't add one), the pages and the time are capped, and anything
// that goes wrong is a scan (no quote check, lower confidence), never a crash or a refused upload.

export type TextPiece = { str: string; x: number; y: number; width: number; fontSize: number };
export type PageText = { page: number; pieces: TextPiece[] };

export type PdfText =
  // The PDF has a text layer worth checking against.
  | { kind: "text"; pageCount: number; pages: PageText[] }
  // It opened, but is (or reads as) a scan: no usable text.
  | { kind: "scan"; pageCount: number }
  // It would not open, or took too long: treated as a scan with an unknown page count.
  | { kind: "unreadable" };

type Options = { maxPages?: number; timeoutMs?: number };

function timeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const out = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("pdf parse timed out")), ms);
  });
  return Promise.race([work, out]).finally(() => clearTimeout(timer));
}

export async function readPdfText(
  bytes: Uint8Array,
  { maxPages = BILL_MAX_PAGES, timeoutMs = PDF_PARSE_MS }: Options = {},
): Promise<PdfText> {
  try {
    return await timeLimit(parse(bytes, maxPages), timeoutMs);
  } catch {
    return { kind: "unreadable" };
  }
}

async function parse(bytes: Uint8Array, maxPages: number): Promise<PdfText> {
  // pdf.js takes ownership of the buffer it is given, so it gets a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const pageCount = pdf.numPages;
    // Beyond the cap nothing is read: the upload step refuses such a file, and a caller that got
    // here anyway checks the page count itself.
    if (pageCount > maxPages) return { kind: "scan", pageCount };
    const { pages: inspected } = await inspectPages(pdf);
    const visible = inspected.reduce(
      (sum, page) => sum + Math.max(page.textLength - page.invisibleTextLength, 0),
      0,
    );
    if (visible < MIN_TEXT_CHARS_PER_PAGE * pageCount) return { kind: "scan", pageCount };
    const { items } = await extractTextItems(pdf);
    return {
      kind: "text",
      pageCount,
      pages: items.map((page, index) => ({
        page: index + 1,
        pieces: page
          .filter((item) => item.str.trim() !== "")
          .map((item) => ({
            str: item.str,
            x: item.x,
            y: item.y,
            width: item.width,
            fontSize: item.fontSize || 10,
          })),
      })),
    };
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}

// The pages of a PDF, for the upload's own limit; null when it can't be opened.
export async function pdfPageCount(
  bytes: Uint8Array,
  { timeoutMs = PDF_PARSE_MS }: Options = {},
): Promise<number | null> {
  try {
    return await timeLimit(
      (async () => {
        const pdf = await getDocumentProxy(new Uint8Array(bytes));
        try {
          return pdf.numPages;
        } finally {
          await pdf.loadingTask.destroy().catch(() => undefined);
        }
      })(),
      timeoutMs,
    );
  } catch {
    return null;
  }
}
