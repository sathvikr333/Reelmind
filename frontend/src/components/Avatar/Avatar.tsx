import { useState } from 'react';
import './Avatar.css';

interface AvatarProps {
  name: string;
  src?: string | null;
  size: number | string;
  /** For the look of the place it sits in (colour, border, type size). */
  className?: string;
  /** In view as soon as the page opens: load it at once, not when scrolled to. */
  eager?: boolean;
}

/* A member's picture, or their initials when there is none (or it fails to
   load). Decorative: the name is always written next to it. */
export function Avatar({ name, src, size, className = '', eager = false }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={`avatar ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      {src && src !== broken ? (
        <img loading={eager ? 'eager' : 'lazy'} decoding="async" src={src} alt="" onError={() => setBroken(src)} />
      ) : (
        name.slice(0, 2).toUpperCase()
      )}
    </span>
  );
}
