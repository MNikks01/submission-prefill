"use client";

import { useActionState, useEffect, useRef } from "react";
import { createInsurer, pasteEmail, type FormState } from "./actions";

export const input = "rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";
export const button =
  "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";
const box = "space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";
const initial: FormState = { error: null, done: 0 };
const FormError = ({ text }: { text: string | null }) => (text ? <p className="text-sm text-red-600">{text}</p> : null);

export function PasteEmailForm() {
  const [state, action, pending] = useActionState(pasteEmail, initial);
  return (
    <details className={box}>
      <summary className="cursor-pointer text-sm font-medium">Paste an email by hand</summary>
      <form action={action} className="space-y-3">
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-sm">
            From
            <input name="from" type="email" required placeholder="rm@broker.example" className={`${input} w-64`} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Subject
            <input name="subject" maxLength={500} className={`${input} w-96`} />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Email text
          <textarea name="text" required rows={8} maxLength={50000} className={`${input} w-full font-mono`} />
        </label>
        <button disabled={pending} className={button}>
          {pending ? "Reading…" : "Read submission"}
        </button>
        <FormError text={state.error} />
      </form>
    </details>
  );
}

export function NewInsurerForm({ example }: { example: string }) {
  const [state, action, pending] = useActionState(createInsurer, initial);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.done) ref.current?.reset();
  }, [state.done]);
  return (
    <form ref={ref} action={action} className={box}>
      <h2 className="text-lg font-semibold">New insurer form</h2>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Insurer
          <input name="name" required maxLength={200} className={`${input} w-64`} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Line
          <select name="line" className={input} defaultValue="motor">
            <option value="motor">Motor (private car)</option>
            <option value="sme_fire">SME fire</option>
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        Mapping (JSON: the insurer&apos;s form field, our field, and the format)
        <textarea name="mapping" required rows={6} defaultValue={example} className={`${input} w-full font-mono`} />
      </label>
      <button disabled={pending} className={button}>
        {pending ? "Saving…" : "Save insurer form"}
      </button>
      <FormError text={state.error} />
    </form>
  );
}
