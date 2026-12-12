"use client";

import { useActionState, useState } from "react";
import { DOCUMENT_TYPES, documentTooBig, MAX_DOCUMENT_BYTES } from "@/config/documents";
import { uploadBill, type FormState } from "./actions";

const ACCEPT = Object.keys(DOCUMENT_TYPES).join(",");

// One file in, then the person is taken to its page, which shows it being read.
export function UploadForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(uploadBill, null);
  // A file past what one request takes never reaches the server's own check: the page would crash to
  // "Something went wrong" (a phone photo can be that big). Said here, before it is sent.
  const [tooBig, setTooBig] = useState(false);
  function checkSize(event: React.FormEvent<HTMLFormElement>) {
    const file = new FormData(event.currentTarget).get("file");
    const over = file instanceof File && file.size > MAX_DOCUMENT_BYTES;
    setTooBig(over);
    if (over) event.preventDefault();
  }
  return (
    <form action={action} onSubmit={checkSize} className="flex flex-col gap-4">
      <label className="flex flex-col gap-2 text-base font-medium">
        Your bill
        <input
          type="file"
          name="file"
          required
          accept={ACCEPT}
          className="block w-full rounded-xl border border-zinc-300 bg-white p-3 text-base file:mr-4 file:rounded-full file:border-0 file:bg-zinc-900 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white dark:border-zinc-700 dark:bg-zinc-900 dark:file:bg-zinc-100 dark:file:text-zinc-900"
        />
        <span className="text-sm font-normal text-zinc-600 dark:text-zinc-400">
          A PDF, or a photo of the bill. Up to {MAX_DOCUMENT_BYTES / 1024 / 1024} MB and 40 pages.
        </span>
      </label>
      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-12 items-center justify-center self-start rounded-full bg-zinc-900 px-7 text-base font-semibold text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
      >
        {pending ? "Sending…" : "Check this bill"}
      </button>
      {tooBig && (
        <p role="alert" className="text-base font-medium">
          {documentTooBig()}
        </p>
      )}
      {state && !state.ok && (
        <p role="alert" className="text-base font-medium">
          {state.message}
        </p>
      )}
    </form>
  );
}
