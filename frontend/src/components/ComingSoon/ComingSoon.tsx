import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import './ComingSoon.css';

interface ComingSoonProps {
  eyebrow: string;
  title: string;
  children: ReactNode;
}

/* A designed "not built yet" page, used until each stage lands. */
export function ComingSoon({ eyebrow, title, children }: ComingSoonProps) {
  return (
    <section className="soon">
      <motion.p
        className="soon__eyebrow"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6 }}
      >
        {eyebrow}
      </motion.p>
      <motion.h1
        className="soon__title"
        initial={{ opacity: 0, y: 40, rotateX: 40 }}
        animate={{ opacity: 1, y: 0, rotateX: 0 }}
        transition={{ duration: 1, ease: [0.16, 1, 0.3, 1], delay: 0.1 }}
      >
        {title}
      </motion.h1>
      <motion.div
        className="soon__body"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.8, delay: 0.4 }}
      >
        {children}
      </motion.div>
    </section>
  );
}
