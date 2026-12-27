import { Link } from 'react-router-dom';
import { getCast } from '../../api/actors';
import { profileUrl } from '../../api/images';
import { useAsync } from '../../hooks/useAsync';
import type { Movie } from '../../types/movie';
import { initials } from '../../utils/format';
import { Avatar } from '../Avatar/Avatar';
import './Cast.css';

/*
  The main actors of a film, each a link to their page. The photos come from
  a separate request; if that fails, the names stored with the film are shown
  instead, so the section is never worse than a plain list.
*/
export function Cast({ film }: { film: Movie }) {
  const cast = useAsync(() => getCast(film.id), [film.id]);

  if (cast.status === 'loading') {
    return (
      <section className="cast-section" aria-label="Cast" aria-busy="true">
        <h2 className="details__h2">Cast</h2>
        <p className="visually-hidden" role="status">
          Loading cast…
        </p>
        <div className="cast-grid" aria-hidden="true">
          {Array.from({ length: film.cast.length || 6 }, (_, i) => (
            <div key={i} className="cast-grid__item film-grid__skeleton" />
          ))}
        </div>
      </section>
    );
  }

  const people = cast.status === 'success' ? cast.data : [];
  if (people.length === 0 && film.cast.length === 0) return null;

  return (
    <section className="cast-section" aria-labelledby="cast-title">
      <h2 id="cast-title" className="details__h2">
        Cast
      </h2>
      {people.length > 0 ? (
        <ul className="cast-grid">
          {people.map((person) => (
            <li key={person.id} className="cast-grid__item">
              {/* `state` lets the actor's page offer the way back to this film. */}
              <Link
                to={`/person/${person.id}`}
                state={{ fromFilm: { id: film.id, title: film.title } }}
                className="cast-card"
              >
                <span className="actor-photo">
                  <Avatar name={initials(person.name)} src={profileUrl(person.profilePath)} size="100%" />
                </span>
                <span className="cast-card__name">{person.name}</span>
                {person.character && (
                  <>
                    <span className="visually-hidden"> as </span>
                    <span className="cast-card__role">{person.character}</span>
                  </>
                )}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="cast">
          {film.cast.map((name) => (
            <li key={name} className="cast__person">
              <span className="cast__avatar" aria-hidden="true">
                {initials(name)}
              </span>
              <span>{name}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
