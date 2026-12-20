import { useEffect, type RefObject } from 'react';

/*
  Lets a mouse user grab a horizontally scrolling strip and drag it, like a
  touch screen does natively. Touch and pen are left alone: the browser
  already scrolls those smoothly.

  A drag that ends on a card must not count as a click on it, so after a real
  drag the next click is swallowed.
*/
export function useDragScroll(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let pressed = false;
    let dragged = false;
    let startX = 0;
    let startLeft = 0;

    function onDown(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      pressed = true;
      dragged = false;
      startX = event.clientX;
      startLeft = el!.scrollLeft;
    }

    function onMove(event: PointerEvent) {
      if (!pressed) return;
      const dx = event.clientX - startX;
      if (!dragged && Math.abs(dx) > 6) {
        dragged = true;
        el!.classList.add('is-dragging');
        el!.style.scrollSnapType = 'none'; // snapping would fight the drag
      }
      if (dragged) el!.scrollLeft = startLeft - dx;
    }

    function onUp() {
      if (!pressed) return;
      pressed = false;
      el!.classList.remove('is-dragging');
      el!.style.scrollSnapType = '';
    }

    function onClick(event: MouseEvent) {
      if (dragged) {
        event.preventDefault();
        event.stopPropagation();
        dragged = false;
      }
    }

    // Stops the browser's own "drag this image/link" ghost from taking over.
    const onDragStart = (event: Event) => event.preventDefault();

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('click', onClick, true);
    el.addEventListener('dragstart', onDragStart);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('click', onClick, true);
      el.removeEventListener('dragstart', onDragStart);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [ref]);
}
