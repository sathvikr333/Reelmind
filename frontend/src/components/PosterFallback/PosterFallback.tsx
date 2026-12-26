import './PosterFallback.css';

interface PosterFallbackProps {
  title: string;
  year?: string | null;
}

/*
  Shown where a film has no poster (common for older or obscure films found
  through search). Instead of an empty grey box it reads like a title card:
  the name set in the display face, the year, a red rule. Purely decorative
  for screen readers, because the card already names the film.
*/
export function PosterFallback({ title, year }: PosterFallbackProps) {
  return (
    <div className="poster-fallback" aria-hidden="true">
      <span className="poster-fallback__mark">No poster</span>
      <span className="poster-fallback__title">{title}</span>
      {year && <span className="poster-fallback__year">{year}</span>}
    </div>
  );
}
