import { useEffect, useState } from 'react';

/* Copies text, and says whether that worked (a browser may refuse it). */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(null), 4000);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }

  return (
    <>
      <button type="button" className="btn btn--ghost" onClick={copy}>
        {label}
      </button>
      <span className="two-factor__copied" role="status">
        {result === 'copied' && 'Copied'}
        {result === 'failed' && 'Couldn’t copy. Select the text and copy it yourself.'}
      </span>
    </>
  );
}
