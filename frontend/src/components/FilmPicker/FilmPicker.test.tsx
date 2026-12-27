import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { movieDto } from '../../test/fixtures';
import { API, server } from '../../test/server';
import { FilmPicker } from './FilmPicker';

describe('film picker', () => {
  it('searches, hands over the pick, and returns focus to the box', async () => {
    server.use(
      http.get(`${API}/movies`, () =>
        HttpResponse.json({ items: [movieDto(8, { title: 'Ran' })], total: 1, limit: 60, offset: 0 }),
      ),
    );
    const onPick = vi.fn();
    render(<FilmPicker label="Film" onPick={onPick} />);
    const box = screen.getByRole('searchbox', { name: 'Film' });
    await userEvent.type(box, 'ran');
    await userEvent.click(await screen.findByRole('button', { name: /Ran/ }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 8, title: 'Ran' }));
    expect(box).toHaveFocus();
    expect(box).toHaveValue('');
  });

  it('a failed search is not "no films"', async () => {
    server.use(http.get(`${API}/movies`, () => new HttpResponse(null, { status: 500 })));
    render(<FilmPicker label="Film" onPick={() => {}} />);
    await userEvent.type(screen.getByRole('searchbox'), 'ran');
    expect(await screen.findByText('Could not search films.')).toBeInTheDocument();
    expect(screen.queryByText('No films found.')).not.toBeInTheDocument();
  });
});
