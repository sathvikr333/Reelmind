import './Logo.css';

// Five sprocket holes around the hub of a film reel (angles 0, 72, 144... degrees).
const HOLES = [
  [16, 8.2],
  [23.4, 13.6],
  [20.6, 22.3],
  [11.4, 22.3],
  [8.6, 13.6],
] as const;

interface LogoProps {
  /** Hide the word mark and show only the reel (collapsed sidebar). */
  compact?: boolean;
}

export function Logo({ compact = false }: LogoProps) {
  return (
    <span className={`logo${compact ? ' logo--compact' : ''}`}>
      <svg className="logo__mark" viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" strokeWidth="2.4" />
        {HOLES.map(([cx, cy]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="2.9" fill="currentColor" />
        ))}
        <circle cx="16" cy="16" r="1.6" fill="currentColor" />
      </svg>
      <span className="logo__word">
        Reel<span className="logo__mind">Mind</span>
      </span>
    </span>
  );
}
