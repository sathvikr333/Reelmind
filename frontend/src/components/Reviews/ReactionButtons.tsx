import type { FilmActivity } from '../../hooks/useFilmActivity';
import { Icon } from '../Icon';

interface ReactionButtonsProps {
  activity: FilmActivity;
}

/*
  Like / Dislike, with the real counts from ReelMind users. One reaction per
  film; pressing the active one again takes it back. Guests are asked to
  sign in. The counts change instantly (optimistic) and are then corrected
  by the server's numbers.
*/
export function ReactionButtons({ activity }: ReactionButtonsProps) {
  const mine = activity.mine?.reaction ?? null;
  const { likeCount, dislikeCount } = activity.stats;

  return (
    <div className="reactions" role="group" aria-label="Your reaction">
      <button
        type="button"
        className="btn btn--ghost reactions__btn"
        aria-pressed={mine === 'like'}
        onClick={() => activity.react('like')}
      >
        <Icon name="thumb-up" />
        <span>{likeCount.toLocaleString('en')}</span>
        <span className="sr-only">likes</span>
      </button>
      <button
        type="button"
        className="btn btn--ghost reactions__btn reactions__btn--down"
        aria-pressed={mine === 'dislike'}
        onClick={() => activity.react('dislike')}
      >
        <Icon name="thumb-down" />
        <span>{dislikeCount.toLocaleString('en')}</span>
        <span className="sr-only">dislikes</span>
      </button>
    </div>
  );
}
