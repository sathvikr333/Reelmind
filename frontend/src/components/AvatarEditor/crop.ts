/*
  The maths of the round crop, kept free of the DOM so it can be tested.
  A crop is a square cut out of the photo: its centre (in photo pixels) and a
  zoom, where 1 takes the largest square that fits.
*/
export interface Size {
  width: number;
  height: number;
}

export interface Crop {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
/** Picture sizes the server accepts and needs (backend/app/images.py). */
export const MIN_OUTPUT = 64;
export const MAX_OUTPUT = 640;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const sideOf = (image: Size, zoom: number) => Math.min(image.width, image.height) / zoom;

/** Keeps the zoom in range and the square inside the photo. */
export function clampCrop(image: Size, crop: Crop): Crop {
  const zoom = clamp(crop.zoom, MIN_ZOOM, MAX_ZOOM);
  const half = sideOf(image, zoom) / 2;
  return { zoom, x: clamp(crop.x, half, image.width - half), y: clamp(crop.y, half, image.height - half) };
}

export const centredCrop = (image: Size): Crop => ({ x: image.width / 2, y: image.height / 2, zoom: MIN_ZOOM });

/** The square to copy out of the photo. */
export function cropRect(image: Size, crop: Crop) {
  const { x, y, zoom } = clampCrop(image, crop);
  const side = sideOf(image, zoom);
  return { sx: x - side / 2, sy: y - side / 2, side };
}

/** Move the PICTURE by a fraction of the frame: dragging it right shows what is further left. */
export function panCrop(image: Size, crop: Crop, dx: number, dy: number): Crop {
  const side = sideOf(image, crop.zoom);
  return clampCrop(image, { ...crop, x: crop.x - dx * side, y: crop.y - dy * side });
}

export const outputSize = (side: number) => clamp(Math.round(side), MIN_OUTPUT, MAX_OUTPUT);
