import { useState } from 'react';
import { logoUrl } from '../../api/images';

interface PlatformLogoProps {
  name: string;
  logoPath: string | null;
  /** "small" sits inside a button. */
  size?: 'normal' | 'small';
}

/* Always decorative: the platform's name is written beside it, or in the dialog. */
export function PlatformLogo({ name, logoPath, size = 'normal' }: PlatformLogoProps) {
  const [broken, setBroken] = useState(false);
  const logo = logoUrl(logoPath);
  const pixels = size === 'small' ? 26 : 40;

  return (
    <span className={size === 'small' ? 'watch__logo watch__logo--small' : 'watch__logo'} aria-hidden="true">
      {logo && !broken ? (
        <img src={logo} alt="" width={pixels} height={pixels} onError={() => setBroken(true)} />
      ) : (
        // Spread, not [0]: it keeps a character made of two code units whole.
        [...name][0]
      )}
    </span>
  );
}
