import { Link } from 'react-router-dom';
import { Logo } from '../Logo/Logo';
import './SiteFooter.css';

export function SiteFooter() {
  return (
    <footer className="footer">
      <div className="footer__marquee" aria-hidden="true">
        <span>Watch · Rate · Remember · Watch · Rate · Remember · Watch · Rate · Remember ·&nbsp;</span>
        <span>Watch · Rate · Remember · Watch · Rate · Remember · Watch · Rate · Remember ·&nbsp;</span>
      </div>
      <div className="footer__bottom">
        <Logo />
        {/* TMDB's terms require this notice wherever its data or images are used. */}
        <p className="footer__credit">
          Film data and images from{' '}
          <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer">
            TMDB
          </a>
          . This product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
        <Link to="/privacy" className="footer__link">
          Privacy policy
        </Link>
      </div>
    </footer>
  );
}
