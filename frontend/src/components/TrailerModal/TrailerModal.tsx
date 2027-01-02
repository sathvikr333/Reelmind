import { usePreferences } from '../../context/preferencesContext';
import { Modal } from '../Modal/Modal';
import type { Movie } from '../../types/movie';
import './TrailerModal.css';

interface TrailerModalProps {
  movie: Movie | null;
  onClose: () => void;
}

/* Plays a YouTube trailer. youtube-nocookie avoids tracking cookies until play. */
export function TrailerModal({ movie, onClose }: TrailerModalProps) {
  const { preferences } = usePreferences();
  const autoplay = preferences.autoplayTrailers ? 1 : 0;
  return (
    <Modal open={movie !== null} onClose={onClose} label={movie ? `${movie.title} trailer` : 'Trailer'}>
      {movie && (
        <figure className="trailer on-image">
          <div className="trailer__frame">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${movie.trailerKey}?autoplay=${autoplay}&rel=0&modestbranding=1`}
              title={`${movie.title} trailer`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
            />
          </div>
          <figcaption className="trailer__caption">
            <span className="trailer__title">{movie.title}</span>
            <span className="trailer__sub">Official trailer</span>
          </figcaption>
        </figure>
      )}
    </Modal>
  );
}
