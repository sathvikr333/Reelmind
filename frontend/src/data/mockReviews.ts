import type { Review } from '../types/review';

type Row = [username: string, rating: number, postedOn: string, body: string];

/* Sample reviews. Later these come from the `reviews` table joined with `users`. */
const ROWS: Record<number, Row[]> = {
  1: [
    ['sandstorm_', 9, '2026-12-02', 'Scale done right. The worm-riding sequence is the best thing I have seen in a cinema this year.'],
    ['kaveh.m', 8, '2026-11-18', 'Slower in the middle than I wanted, but that final act earns every minute.'],
  ],
  2: [
    ['frame_by_frame', 9, '2026-10-30', 'Three hours that feel like ninety minutes. The sound design alone deserves a second viewing.'],
    ['nora.reads', 8, '2026-09-12', 'Murphy is extraordinary. The black-and-white thread is what makes it click.'],
  ],
  3: [
    ['spiderfan_88', 10, '2026-12-10', 'Every frame looks like a different painting. I did not know animation could still surprise me.'],
    ['lena_o', 9, '2026-06-30', 'Miles gets the best arc of any hero in years. That cliffhanger is cruel.'],
  ],
  4: [
    ['orbit_dreams', 10, '2026-11-05', 'The docking scene with the organ score. Nothing else needs to be said.'],
    ['d.park', 9, '2026-08-21', 'The emotional core is a father and daughter, and it never lets go of that.'],
  ],
  5: [
    ['multiverse_mo', 9, '2026-07-14', 'Absurd, tender and somehow perfectly controlled. The rock scene made me cry.'],
    ['tess.w', 8, '2026-05-03', 'The first twenty minutes are chaos by design. Stay with it.'],
  ],
  6: [
    ['totem_spinner', 9, '2026-10-02', 'Still the cleanest high-concept thriller. The hallway fight holds up.'],
    ['ravi_k', 9, '2026-08-27', 'I rewatch it every year and notice something new in the layering.'],
  ],
  7: [
    ['seoul_nights', 10, '2026-11-11', 'A film that changes genre without losing you once. The staircase shot is perfect.'],
    ['mira.t', 9, '2026-09-04', 'Funny first, then devastating. Great ensemble work.'],
  ],
  8: [
    ['gotham_calling', 10, '2026-12-01', 'Ledger is untouchable. The interrogation scene is a masterclass in tension.'],
    ['alfie_b', 9, '2026-07-09', 'The best superhero film because it is really a crime film.'],
  ],
  9: [
    ['stairs_at_dusk', 8, '2026-10-19', 'Uncomfortable on purpose. Phoenix carries every single scene.'],
    ['jonah_w', 7, '2026-06-22', 'Brilliant lead performance, though the script is less layered than people claim.'],
  ],
  10: [
    ['avenger_mike', 8, '2026-04-27', 'A huge payoff for a decade of films. The portal scene gave me chills.'],
    ['priya_s', 7, '2026-03-15', 'Emotional, long, and a little overstuffed, but the ending lands.'],
  ],
  11: [
    ['bathhouse_blue', 10, '2026-11-29', 'Pure wonder. Every background is worth pausing to look at.'],
    ['okabe_t', 10, '2026-09-18', 'I grew up with it and it still feels new each time.'],
  ],
  12: [
    ['soap_maker', 9, '2026-10-08', 'Sharper and funnier than its reputation. The twist is only the second best part.'],
    ['ellis_r', 8, '2026-05-30', 'A film about being angry at nothing in particular, made with real style.'],
  ],
  13: [
    ['royale_w_cheese', 10, '2026-12-05', 'Dialogue you can quote forever, and a structure that still feels fresh.'],
    ['vince_h', 9, '2026-08-01', 'The diner scene. That is the whole review.'],
  ],
  14: [
    ['don_corleone_fan', 10, '2026-11-22', 'Patient, tragic, perfect. Every character has weight.'],
    ['mariam_a', 10, '2026-07-25', 'The baptism sequence is the best use of editing in cinema.'],
  ],
};

export const MOCK_REVIEWS: Review[] = Object.entries(ROWS).flatMap(([movieId, rows]) =>
  rows.map(([username, rating, postedOn, body], i) => ({
    id: `seed-${movieId}-${i}`,
    movieId: Number(movieId),
    username,
    rating,
    postedOn,
    body,
  })),
);
