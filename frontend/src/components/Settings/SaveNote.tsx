import { Icon } from '../Icon';

export type SaveState = 'saving' | 'saved' | 'failed' | undefined;

/* What happened to the last change of one setting. Always in the page, so
   screen readers hear the text when it appears. */
export function SaveNote({ state }: { state: SaveState }) {
  return (
    <p className={`save-note save-note--${state ?? 'idle'}`} role="status">
      {state === 'saving' && 'Saving…'}
      {state === 'saved' && (
        <>
          <Icon name="check" /> Saved
        </>
      )}
      {state === 'failed' && 'Couldn’t save that, so it has been put back. Please try again.'}
    </p>
  );
}
