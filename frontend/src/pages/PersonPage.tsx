import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { getActor, getFilmography } from '../api/actors';
import { posterUrl, profileUrl } from '../api/images';
import { Avatar } from '../components/Avatar/Avatar';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { Icon } from '../components/Icon';
import { MovieCard } from '../components/MovieCard/MovieCard';
import { PosterFallback } from '../components/PosterFallback/PosterFallback';
import { ShowMore } from '../components/ShowMore/ShowMore';
import { SiteFooter } from '../components/SiteFooter/SiteFooter';
import { Tilt } from '../components/Tilt/Tilt';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { usePaged } from '../hooks/usePaged';
import type { FilmCredit, FilmPerson } from '../types/actor';
import { ageOn, formatRating, initials, localToday } from '../utils/format';
import '../components/Cast/Cast.css';
import './PersonPage.css';

const EASE = [0.16, 1, 0.3, 1] as const;
// UTC: a date without a time is midnight UTC, which is the day before in America.
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const LONG_BIO = 600; // characters; six lines hold about 480

/** An actor: photo, facts, biography and every film they were in. */
export function PersonPage() {
  const { id } = useParams();
  const personId = Number(id);
  const person = useAsync(() => getActor(personId), [personId]);

  useDocumentTitle(person.status === 'success' ? (person.data?.name ?? 'Not found') : null);

  if (person.status === 'loading') {
    return (
      <section className="page actor" aria-busy="true">
        <p className="visually-hidden" role="status">
          Loading person…
        </p>
        <div className="actor__head">
          <div className="actor__photo film-grid__skeleton" />
          <div className="actor__title">
            <div className="actor__name-skeleton film-grid__skeleton" />
          </div>
        </div>
        <WakingNotice />
      </section>
    );
  }
  if (person.status === 'error') {
    return (
      <section className="page actor">
        <ErrorState message="Could not load this person." onRetry={person.reload} />
      </section>
    );
  }
  if (!person.data) {
    return (
      <ComingSoon eyebrow="404" title="No such person">
        <p>
          That person isn’t in our archive. <Link to="/">Back to home</Link>
        </p>
      </ComingSoon>
    );
  }
  // key: another actor gets a fresh page (biography closed, first films).
  return <PersonView key={person.data.id} person={person.data} />;
}

function PersonView({ person }: { person: FilmPerson }) {
  const location = useLocation();
  // Kept from the first render: while this page fades out, the location is
  // already the next page's and the link would change under the pointer.
  const [from] = useState(() => (location.state as { fromFilm?: { id: number; title: string } } | null)?.fromFilm);
  const facts = factsOf(person);

  return (
    <>
      <section className="page actor">
        <Link to={from ? `/movie/${from.id}` : '/'} className="btn btn--link actor__back">
          <Icon name="chevron-left" /> {from ? `Back to ${from.title}` : 'Back to home'}
        </Link>

        <header className="actor__head">
          <Tilt className="actor__photo" degrees={8}>
            <motion.div
              className="actor-photo"
              initial={{ opacity: 0, y: 40, rotateY: -18 }}
              animate={{ opacity: 1, y: 0, rotateY: 0 }}
              transition={{ duration: 1, ease: EASE }}
            >
              <Avatar name={initials(person.name)} src={profileUrl(person.profilePath, 'h632')} size="100%" eager />
            </motion.div>
          </Tilt>
          <motion.div
            className="actor__title"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: EASE, delay: 0.1 }}
          >
            {person.knownFor && <p className="actor__eyebrow">{person.knownFor}</p>}
            <h1 className="actor__name">{person.name}</h1>
          </motion.div>
          <motion.div
            className="actor__info"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: EASE, delay: 0.2 }}
          >
            {facts.length > 0 && (
              <dl className="actor__facts">
                {facts.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <Biography text={person.biography} />
          </motion.div>
        </header>

        <section aria-labelledby="films-title">
          <h2 id="films-title" className="actor__h2">
            Filmography{' '}
            {person.filmsTotal > 0 && (
              <span className="actor__count">
                {person.filmsTotal.toLocaleString('en')} {person.filmsTotal === 1 ? 'film' : 'films'}
              </span>
            )}
          </h2>
          <Filmography personId={person.id} />
        </section>
      </section>
      <SiteFooter />
    </>
  );
}

/** Only what is known: a missing fact is left out, never "Unknown". */
function factsOf({ birthday, deathday, placeOfBirth }: FilmPerson): [string, string][] {
  const show = (date: string) => dateFormat.format(new Date(date));
  const facts: [string, string][] = [];
  if (birthday) facts.push(['Born', deathday ? show(birthday) : `${show(birthday)} (age ${ageOn(birthday, localToday())})`]);
  if (deathday) facts.push(['Died', birthday ? `${show(deathday)} (aged ${ageOn(birthday, deathday)})` : show(deathday)]);
  if (placeOfBirth) facts.push(['Place of birth', placeOfBirth]);
  return facts;
}

function Biography({ text }: { text: string | null }) {
  const [open, setOpen] = useState(false);
  const long = (text?.length ?? 0) > LONG_BIO;
  return (
    <section aria-labelledby="bio-title">
      <h2 id="bio-title" className="actor__h2">
        Biography
      </h2>
      <p id="person-bio" className={`actor__bio${long && !open ? ' is-clamped' : ''}`}>
        {text ?? 'No biography yet.'}
      </p>
      {long && (
        <button
          type="button"
          className="btn btn--link actor__more"
          aria-expanded={open}
          aria-controls="person-bio"
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Read more'}
        </button>
      )}
    </section>
  );
}

function Filmography({ personId }: { personId: number }) {
  const paged = usePaged<FilmCredit>((cursor) => getFilmography(personId, cursor), String(personId));

  if (paged.status === 'loading') {
    return (
      <>
        <p className="visually-hidden" role="status">
          Loading filmography…
        </p>
        <div className="film-grid" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="film-grid__skeleton" />
          ))}
        </div>
      </>
    );
  }
  if (paged.status === 'error') return <ErrorState message="Could not load the filmography." onRetry={paged.reload} />;
  if (paged.items.length === 0) return <p className="actor__note">No films listed yet.</p>;
  // If TMDB's list changes while you read, the next page could repeat a film.
  const films = [...new Map(paged.items.map((film) => [film.tmdbId, film])).values()];
  return (
    <>
      <ul className="film-grid">
        {films.map((film) => (
          <li key={film.tmdbId} className="actor__film">
            {film.movie ? <MovieCard movie={film.movie} /> : <UnlinkedCard film={film} />}
            {film.character && <p className="actor__role">as {film.character}</p>}
          </li>
        ))}
      </ul>
      <ShowMore paged={paged} />
    </>
  );
}

/** A film ReelMind has no page for (yet): the same card, without a link. */
function UnlinkedCard({ film }: { film: FilmCredit }) {
  const year = film.releaseDate?.slice(0, 4) ?? null;
  return (
    <article className="card card--poster card--static">
      <div className="card__frame">
        <div className="card__media is-loaded">
          {film.posterPath ? (
            <img src={posterUrl(film.posterPath)} alt="" loading="lazy" decoding="async" width={342} height={513} />
          ) : (
            <PosterFallback title={film.title} year={year} />
          )}
        </div>
      </div>
      <div className="card__caption">
        <h3 className="card__title">{film.title}</h3>
        <p className="card__meta">
          <span className="card__rating">
            <Icon name="star" />
            {formatRating(film.rating)}
          </span>
          {year && <span>{year}</span>}
        </p>
      </div>
    </article>
  );
}
