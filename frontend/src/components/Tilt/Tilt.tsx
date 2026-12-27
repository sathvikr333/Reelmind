import type { PointerEvent, ReactNode } from 'react';
import { motion, useMotionValue, useReducedMotionConfig, useSpring, useTransform } from 'motion/react';
import { useMediaQuery } from '../../hooks/useMediaQuery';

interface TiltProps {
  children: ReactNode;
  className?: string;
  /** Maximum rotation in degrees. */
  degrees?: number;
}

/*
  Wraps anything in a 3D tilt that follows the mouse. Reusable: the film page
  poster uses it. It does nothing for touch screens or reduced-motion users.
*/
export function Tilt({ children, className, degrees = 12 }: TiltProps) {
  const reduceMotion = useReducedMotionConfig();
  const canHover = useMediaQuery('(hover: hover) and (pointer: fine)');
  const px = useMotionValue(0.5);
  const py = useMotionValue(0.5);
  const spring = { stiffness: 220, damping: 20 };
  const rotateX = useSpring(useTransform(py, [0, 1], [degrees, -degrees]), spring);
  const rotateY = useSpring(useTransform(px, [0, 1], [-degrees, degrees]), spring);
  const enabled = canHover && !reduceMotion;

  function handleMove(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || event.pointerType !== 'mouse') return;
    const box = event.currentTarget.getBoundingClientRect();
    px.set((event.clientX - box.left) / box.width);
    py.set((event.clientY - box.top) / box.height);
  }

  function reset() {
    px.set(0.5);
    py.set(0.5);
  }

  return (
    <div className={className} style={{ perspective: 1000 }} onPointerMove={handleMove} onPointerLeave={reset}>
      <motion.div style={enabled ? { rotateX, rotateY, transformStyle: 'preserve-3d' } : undefined}>{children}</motion.div>
    </div>
  );
}
