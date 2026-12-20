/*
  Pretend history for the signed-in user. When the backend exists these rows
  come from the `diary` and `reviews` tables (see backend/sql/schema.sql).
*/
export interface DiaryEntry {
  movieId: number;
  watchedOn: string; // ISO date
  rating: number; // 1-10
}

export interface MyReview {
  movieId: number;
  rating: number;
  postedOn: string;
  body: string;
}

export const MOCK_DIARY: DiaryEntry[] = [
  { movieId: 14, watchedOn: '2026-01-04', rating: 10 },
  { movieId: 6, watchedOn: '2026-01-19', rating: 9 },
  { movieId: 7, watchedOn: '2026-02-08', rating: 9 },
  { movieId: 12, watchedOn: '2026-02-22', rating: 8 },
  { movieId: 13, watchedOn: '2026-03-14', rating: 9 },
  { movieId: 11, watchedOn: '2026-03-29', rating: 10 },
  { movieId: 8, watchedOn: '2026-04-05', rating: 10 },
  { movieId: 9, watchedOn: '2026-04-12', rating: 7 },
  { movieId: 4, watchedOn: '2026-04-27', rating: 9 },
  { movieId: 10, watchedOn: '2026-05-16', rating: 7 },
  { movieId: 5, watchedOn: '2026-06-07', rating: 9 },
  { movieId: 3, watchedOn: '2026-06-21', rating: 9 },
  { movieId: 2, watchedOn: '2026-07-20', rating: 8 },
  { movieId: 1, watchedOn: '2026-08-03', rating: 9 },
  { movieId: 6, watchedOn: '2026-08-30', rating: 9 }, // a rewatch
  { movieId: 4, watchedOn: '2026-09-13', rating: 10 }, // a rewatch
  { movieId: 7, watchedOn: '2026-10-11', rating: 9 },
  { movieId: 2, watchedOn: '2026-11-02', rating: 8 },
  { movieId: 8, watchedOn: '2026-11-23', rating: 10 },
  { movieId: 1, watchedOn: '2026-12-08', rating: 9 },
  { movieId: 3, watchedOn: '2026-12-15', rating: 10 },
];

export const MOCK_MY_REVIEWS: MyReview[] = [
  {
    movieId: 8,
    rating: 10,
    postedOn: '2026-11-24',
    body: 'Still the best villain performance in a superhero film. Every rewatch the interrogation scene lands harder.',
  },
  {
    movieId: 4,
    rating: 10,
    postedOn: '2026-09-14',
    body: 'The docking sequence alone is worth the ticket. The organ score does half the storytelling.',
  },
  {
    movieId: 7,
    rating: 9,
    postedOn: '2026-10-12',
    body: 'A film that changes genre three times and never loses you. The staircase stays with me.',
  },
];
