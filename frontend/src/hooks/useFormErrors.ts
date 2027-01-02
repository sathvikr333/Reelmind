import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { explainError, type Problem } from '../utils/explainError';
import { reportError } from '../utils/reportError';

const NOTHING = { fields: {}, message: '' };

/*
  When a form's mistakes are shown. The form works out what is wrong with its
  values on every render (utils/rules.ts); this decides when to say it:
  - after you leave a field you typed in (not while you are still typing, and
    not for a field you only passed through),
  - for every field once you submit, with the first wrong one focused.
  A mistake disappears the moment it is fixed. One that only the server can
  see ("that username is taken") disappears when that field is changed.
*/
export function useFormErrors<F extends string>(wrong: Record<F, string>) {
  const form = useRef<HTMLFormElement>(null);
  const [left, setLeft] = useState<ReadonlySet<F>>(new Set());
  const [problem, setProblem] = useState<Problem<F>>(NOTHING);
  // Goes up when the first wrong field should be focused, after it is drawn.
  const [focusAsked, setFocusAsked] = useState(0);
  useEffect(() => {
    if (focusAsked) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusAsked]);

  const names = Object.keys(wrong) as F[];

  /** After a refused request. Say it with `explained`, or let the error speak. */
  function fail(error: unknown, explained: Problem<F> = explainError<F>(error)) {
    if (!(error instanceof ApiError)) reportError(error);
    setProblem(explained);
    if (Object.keys(explained.fields).length > 0) setFocusAsked((n) => n + 1);
  }

  return {
    /** Put it on the <form>, so the first wrong field can be found. */
    form,
    message: problem.message,
    reference: problem.reference,
    errorOf: (name: F): string => problem.fields[name] || (left.has(name) ? wrong[name] : ''),
    /** Call it when the value changes. */
    changed(name: F) {
      if (problem.fields[name]) setProblem((p) => ({ ...p, fields: { ...p.fields, [name]: undefined } }));
    },
    /** Call it when the field loses focus. */
    leave(name: F, value: string) {
      if (value && !left.has(name)) setLeft(new Set([...left, name]));
    },
    /** On submit: true when nothing is wrong. Otherwise shows it all. */
    check(): boolean {
      setProblem(NOTHING);
      setLeft(new Set(names));
      if (names.every((name) => !wrong[name])) return true;
      setFocusAsked((n) => n + 1);
      return false;
    },
    fail,
    /** Forget everything: the form starts again. */
    reset() {
      setLeft(new Set());
      setProblem(NOTHING);
    },
  };
}
