import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { centredCrop, clampCrop, cropRect, MAX_ZOOM, MIN_ZOOM, outputSize, panCrop, type Crop } from './crop';

const PREVIEW = 480; // canvas pixels; CSS scales it to the dialog
const STEP = 0.04; // one press moves 4% of the frame
const MOVES = [
  ['Left', -STEP, 0],
  ['Right', STEP, 0],
  ['Up', 0, -STEP],
  ['Down', 0, STEP],
] as const;

function draw(canvas: HTMLCanvasElement, image: ImageBitmap, crop: Crop, size: number) {
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser can’t edit pictures.');
  const { sx, sy, side } = cropRect(image, crop);
  context.drawImage(image, sx, sy, side, side, 0, 0, size, size);
}

const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));

/** The cropped square as a WebP, or JPEG where the browser can't make WebP. */
async function exportCrop(image: ImageBitmap, crop: Crop): Promise<Blob> {
  const canvas = document.createElement('canvas');
  draw(canvas, image, crop, outputSize(cropRect(image, crop).side));
  const webp = await toBlob(canvas, 'image/webp');
  const blob = webp?.type === 'image/webp' ? webp : await toBlob(canvas, 'image/jpeg');
  if (!blob) throw new Error('This browser couldn’t prepare the picture.');
  return blob;
}

interface CropDialogProps {
  image: ImageBitmap;
  busy: boolean;
  error: string;
  onSave: (picture: () => Promise<Blob>) => void;
  onCancel: () => void;
}

export function CropDialog({ image, busy, error, onSave, onCancel }: CropDialogProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [crop, setCrop] = useState<Crop>(() => centredCrop(image));
  const last = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (canvas.current?.getContext('2d')) draw(canvas.current, image, crop, PREVIEW);
  }, [image, crop]);

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!last.current) return;
    const width = event.currentTarget.clientWidth || PREVIEW;
    const dx = (event.clientX - last.current.x) / width;
    const dy = (event.clientY - last.current.y) / width;
    last.current = { x: event.clientX, y: event.clientY };
    setCrop((c) => panCrop(image, c, dx, dy));
  }

  const nudge = (dx: number, dy: number) => setCrop((c) => panCrop(image, c, dx, dy));

  function arrows(event: KeyboardEvent) {
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-STEP, 0],
      ArrowRight: [STEP, 0],
      ArrowUp: [0, -STEP],
      ArrowDown: [0, STEP],
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault(); // or the dialog scrolls as well
    nudge(...step);
  }

  return (
    <div className="crop">
      <h2 className="crop__title">Position your photo</h2>
      <p className="crop__help" id="crop-help">
        Drag the picture, or focus it and use the arrow keys.
      </p>
      <div className="crop__frame">
        <canvas
          ref={canvas}
          width={PREVIEW}
          height={PREVIEW}
          tabIndex={0}
          role="application"
          aria-label="Picture position"
          aria-describedby="crop-help"
          onKeyDown={arrows}
          onPointerDown={(e) => {
            last.current = { x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={move}
          onPointerUp={() => (last.current = null)}
          onPointerCancel={() => (last.current = null)}
        />
      </div>
      {/* The same moves as dragging, one press at a time. */}
      <div className="crop__moves" role="group" aria-label="Move picture">
        {MOVES.map(([word, dx, dy]) => (
          <button
            key={word}
            type="button"
            className="btn btn--ghost btn--small"
            aria-label={`Move ${word.toLowerCase()}`}
            onClick={() => nudge(dx, dy)}
          >
            {word}
          </button>
        ))}
      </div>
      <label className="crop__zoom">
        <span>Zoom</span>
        <input
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={0.05}
          value={crop.zoom}
          onChange={(e) => setCrop((c) => clampCrop(image, { ...c, zoom: Number(e.target.value) }))}
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="crop__actions">
        {/* aria-disabled keeps focus on the button; save() and cancel() ignore a busy click. */}
        <button type="button" className="btn btn--ghost" onClick={onCancel} aria-disabled={busy || undefined}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn--primary"
          aria-disabled={busy || undefined}
          onClick={() => onSave(() => exportCrop(image, crop))}
        >
          {busy ? 'Uploading…' : 'Save photo'}
        </button>
      </div>
    </div>
  );
}
