import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import './PageHeader.css';

interface PageHeaderProps {
  eyebrow: string;
  title: string;
  /** "sm" for titles that can be long (like a search summary). */
  size?: 'lg' | 'sm';
  children?: ReactNode;
}

/*
  The same heading on every page: a small red label and a big display title.
  Having ONE component for it keeps spacing, type and the entrance animation
  identical everywhere, and changing it changes every page at once.
*/
export function PageHeader({ eyebrow, title, size = 'lg', children }: PageHeaderProps) {
  return (
    <header className="page-head">
      <motion.p
        className="page-head__eyebrow"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
      >
        {eyebrow}
      </motion.p>
      <motion.h1
        className={`page-head__title page-head__title--${size}`}
        initial={{ opacity: 0, y: 36, rotateX: 28 }}
        animate={{ opacity: 1, y: 0, rotateX: 0 }}
        transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.08 }}
      >
        {title}
      </motion.h1>
      {children}
    </header>
  );
}
