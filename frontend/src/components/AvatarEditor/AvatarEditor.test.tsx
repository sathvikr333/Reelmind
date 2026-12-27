import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, endSession } from '../../api/client';
import { uploadAvatar } from '../../api/settings';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { AvatarEditor } from './AvatarEditor';
import { centredCrop, clampCrop, cropRect, outputSize, panCrop } from './crop';

// Vitest can't send a jsdom Blob through fetch, so the upload call itself is faked.
vi.mock('../../api/settings', async (original) => ({
  ...(await original<typeof import('../../api/settings')>()),
  uploadAvatar: vi.fn(),
}));

beforeEach(() => server.use(http.get(`${API}/me/watchlist`, () => HttpResponse.json([]))));
afterEach(() => endSession());

describe('crop maths', () => {
  const photo = { width: 1000, height: 600 };

  it('starts with the largest centred square', () => {
    expect(cropRect(photo, centredCrop(photo))).toEqual({ sx: 200, sy: 0, side: 600 });
  });

  it('zooms about the centre and limits the zoom', () => {
    expect(cropRect(photo, { x: 500, y: 300, zoom: 2 })).toEqual({ sx: 350, sy: 150, side: 300 });
    expect(clampCrop(photo, { x: 500, y: 300, zoom: 99 }).zoom).toBe(4);
    expect(clampCrop(photo, { x: 500, y: 300, zoom: 0 }).zoom).toBe(1);
  });

  it('never leaves the photo, however far you drag', () => {
    const start = { x: 500, y: 300, zoom: 2 };
    // Dragging the picture right shows what is further left.
    expect(cropRect(photo, panCrop(photo, start, 0.5, 0)).sx).toBe(200);
    expect(cropRect(photo, panCrop(photo, start, 99, 99))).toEqual({ sx: 0, sy: 0, side: 300 });
    expect(cropRect(photo, panCrop(photo, start, -99, -99))).toEqual({ sx: 700, sy: 300, side: 300 });
  });

  it('keeps the output between what the server accepts', () => {
    expect(outputSize(2000)).toBe(640);
    expect(outputSize(20)).toBe(64);
    expect(outputSize(300.4)).toBe(300);
  });
});

const file = (name: string, type: string, size = 10) => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

/** jsdom has no picture decoding or canvas: stand-ins that record the calls. */
function fakeCanvas() {
  const drawImage = vi.fn();
  const decode = vi.fn(async () => ({ width: 800, height: 800, close: vi.fn() }));
  vi.stubGlobal('createImageBitmap', decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (done, type) {
    done(new Blob(['img'], { type }));
  });
  return { drawImage, decode };
}

const pick = async () => {
  await screen.findByText('Choose a photo');
  return document.querySelector<HTMLInputElement>('input[type="file"]')!;
};

describe('profile photo', () => {
  it('refuses the wrong type and files over 5 MB, in words', async () => {
    signedIn();
    renderApp(<AvatarEditor />);
    const input = await pick();
    fireEvent.change(input, { target: { files: [file('a.gif', 'image/gif')] } });
    expect(screen.getByRole('alert')).toHaveTextContent('JPEG, PNG or WebP');
    fireEvent.change(input, { target: { files: [file('a.png', 'image/png', 6 * 1024 * 1024)] } });
    expect(screen.getByRole('alert')).toHaveTextContent('over 5 MB');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('crops, respecting camera rotation, uploads, and reports failure or success', async () => {
    signedIn();
    const { decode, drawImage } = fakeCanvas();
    const user = { id: 1, name: 'ada', email: 'ada@example.com', displayName: null, emailVerified: false };
    vi.mocked(uploadAvatar)
      .mockRejectedValueOnce(new ApiError(422, 'That picture is too small.', 'That picture is too small.'))
      .mockResolvedValueOnce({ ...user, avatarUrl: `${API}/media/avatars/x.webp` });
    renderApp(<AvatarEditor />);
    await userEvent.upload(await pick(), file('a.png', 'image/png'));
    const dialog = await screen.findByRole('dialog');
    expect(decode).toHaveBeenCalledWith(expect.anything(), { imageOrientation: 'from-image' });

    // Zoom in, then nudge with the keyboard: the square drawn moves left.
    fireEvent.change(within(dialog).getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } });
    fireEvent.keyDown(within(dialog).getByRole('application', { name: 'Picture position' }), { key: 'ArrowRight' });
    await waitFor(() => expect(drawImage.mock.lastCall?.slice(1, 5)).toEqual([184, 200, 400, 400]));

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save photo' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('That picture is too small.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save photo' }));
    expect(await screen.findByText('Photo updated.')).toBeInTheDocument();
    expect(vi.mocked(uploadAvatar).mock.calls.map(([picture]) => picture.type)).toEqual(['image/webp', 'image/webp']);
    // The signed-in user now has the picture, so it can be removed.
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeInTheDocument();
  });

  it('hides uploading when the server can’t store pictures', async () => {
    signedIn();
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ email: true, avatars: false })));
    renderApp(<AvatarEditor />);
    expect(await screen.findByText(/uploads aren’t set up/i)).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});
