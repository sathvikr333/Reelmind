import { useLocalStorage } from '../../hooks/useLocalStorage';
import { Icon } from '../Icon';

type Reaction = 'like' | 'dislike';

interface ReactionButtonsProps {
  movieId: number;
}

/*
  Like / Dislike. You can hold only one reaction per film, and pressing the
  active one again takes it back. The counts are the sample "everyone else"
  numbers plus your own vote, so they visibly respond when you click.
*/
export function ReactionButtons({ movieId }: ReactionButtonsProps) {
  const [reactions, setReactions] = useLocalStorage<Record<number, Reaction>>('reelmind.reactions', {});
  const mine = reactions[movieId];

  const baseLikes = 1000 + movieId * 137;
  const baseDislikes = 40 + movieId * 9;

  function press(reaction: Reaction) {
    setReactions((previous) => {
      const next = { ...previous };
      if (previous[movieId] === reaction) delete next[movieId];
      else next[movieId] = reaction;
      return next;
    });
  }

  return (
    <div className="reactions" role="group" aria-label="Your reaction">
      <button type="button" className="btn btn--ghost reactions__btn" aria-pressed={mine === 'like'} onClick={() => press('like')}>
        <Icon name="thumb-up" />
        <span>{(baseLikes + (mine === 'like' ? 1 : 0)).toLocaleString('en')}</span>
        <span className="sr-only">likes</span>
      </button>
      <button
        type="button"
        className="btn btn--ghost reactions__btn reactions__btn--down"
        aria-pressed={mine === 'dislike'}
        onClick={() => press('dislike')}
      >
        <Icon name="thumb-down" />
        <span>{baseDislikes + (mine === 'dislike' ? 1 : 0)}</span>
        <span className="sr-only">dislikes</span>
      </button>
    </div>
  );
}
