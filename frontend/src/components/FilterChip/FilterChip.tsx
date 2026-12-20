import './FilterChip.css';

interface FilterChipProps {
  label: string;
  /** Is this option the one currently applied? */
  active: boolean;
  onToggle: () => void;
}

/*
  A pill-shaped on/off button for filters. It is "dumb" on purpose: it does
  not know what it filters. The page owns the state and passes `active` down
  and `onToggle` up (props down, events up).
*/
export function FilterChip({ label, active, onToggle }: FilterChipProps) {
  return (
    <button type="button" className="chip" aria-pressed={active} onClick={onToggle}>
      {label}
    </button>
  );
}
