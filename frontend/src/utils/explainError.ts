import { ApiError } from '../api/client';

/** What a form shows after a refused request. */
export interface Problem<F extends string> {
  /** The sentence for each field the server refused. */
  fields: Partial<Record<F, string>>;
  /** For the whole form; '' when the fields say it all. */
  message: string;
  /** Quote this and the server's log can be found. Only for errors of ours. */
  reference?: string;
}

/** The server's name for a field, and what to say about it. Never the
    server's own reason: that is "String should match pattern '^[A-Za...". */
export type FieldMap<F extends string> = Record<string, { field: F; text: string }>;

export function waitText(seconds: number | undefined): string {
  if (!seconds) return 'Please wait a few minutes and try again.';
  if (seconds < 60) return `Please try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `Please try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
  const hours = Math.ceil(seconds / 3600);
  return `Please try again in about ${hours} ${hours === 1 ? 'hour' : 'hours'}.`;
}

const whole = (message: string, reference?: string) => ({ fields: {}, message, reference });

/** Sorts a failed request into "this field" and "not your mistake". */
export function explainError<F extends string>(error: unknown, map: FieldMap<F> = {}): Problem<F> {
  // fetch() throws a TypeError when it gets no answer at all.
  if (error instanceof TypeError) {
    return whole('We can’t reach ReelMind right now. Check your connection and try again; nothing you typed is lost.');
  }
  if (!(error instanceof ApiError)) return whole('Something went wrong on our side. Please try again.');

  const { status, code, detail, requestId } = error;
  if (status === 0) {
    return whole('ReelMind is taking too long to answer. Please try again in a moment; nothing you typed is lost.');
  }
  if (code === 'feature_off') return whole('This is switched off at the moment. Please try again later.');
  if (status === 429) return whole(`Too many tries. ${waitText(error.retryAfter)}`);
  if (status >= 500) {
    // With a code, the sentence was written for this case.
    if (code && status === 503) return whole(typeof detail === 'string' ? detail : error.message);
    return whole('Something went wrong on our side, not with what you typed. Please try again in a moment.', requestId);
  }
  if (status === 422) {
    const fields: Partial<Record<F, string>> = {};
    for (const issue of error.issues) {
      const known = map[issue.field];
      if (known) fields[known.field] = known.text;
    }
    const found = Object.keys(fields).length > 0;
    return { fields, message: found ? '' : 'Some of this can’t be saved as it is. Please check it and try again.' };
  }
  return whole(typeof detail === 'string' ? detail : 'That didn’t work. Please try again.');
}

/** The same sentence under one field instead of above the form. */
export function atField<F extends string>(field: F, text: string): Problem<F> {
  return { fields: { [field]: text } as Partial<Record<F, string>>, message: '' };
}
