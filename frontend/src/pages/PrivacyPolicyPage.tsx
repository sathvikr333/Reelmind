import { Link } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { SiteFooter } from '../components/SiteFooter/SiteFooter';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import './PrivacyPolicyPage.css';

/*
  Written from what the code does. When the code starts storing or sending
  something new, this page must change with it.
*/
export function PrivacyPolicyPage() {
  useDocumentTitle('Privacy policy');
  return (
    <>
      <article className="page policy">
        <PageHeader eyebrow="ReelMind" title="Privacy policy" />
        <p>
          ReelMind is a film diary built as a learning project. This page says what it stores, who can see it and how to
          remove it. It shows no adverts and uses no analytics or tracking scripts.
        </p>

        <h2>What is stored when you have an account</h2>
        <ul>
          <li>Your username and email address. Your email is never shown to other members.</li>
          <li>Your password, only as a one-way hash (Argon2id). The password itself is not kept.</li>
          <li>
            If you switch on two-factor sign-in: the secret your authenticator app shares with us, stored encrypted, and
            your recovery codes only as one-way fingerprints. We can’t show you those codes again.
          </li>
          <li>Anything you add: display name, bio, photo, ratings, likes, reviews, diary and watchlist.</li>
          <li>Connections, requests, blocks, groups and what you post in them, and your notifications.</li>
          <li>Your privacy settings and preferences.</li>
          <li>
            For each device you sign in on: your browser’s identification text (shown to you as, for example, “Chrome on
            Windows”) and when you signed in and were last active.
          </li>
        </ul>

        <h2>Who can see it</h2>
        <p>
          You choose in <Link to="/settings/privacy">privacy settings</Link>. Some things are public unless you change
          them, such as ratings, reviews and watched films; a watchlist starts private. Film averages and counts include
          everyone’s ratings without names.
        </p>

        <h2>Photos</h2>
        <p>
          An uploaded photo is re-encoded before it is stored, which removes metadata such as where it was taken. Anyone
          who has the picture’s address can view it.
        </p>

        <h2>Cookies and browser storage</h2>
        <ul>
          <li>
            One cookie keeps you signed in. Scripts cannot read it. It is renewed as you use the site, lasts up to 30
            days without use and never more than 180 days.
          </li>
          <li>
            Your browser’s local storage holds a note that you are signed in (not a password or token), a guest’s
            watchlist and preferences, watchlist changes waiting to be saved, and the country and streaming service you
            chose for “Watch movie”.
          </li>
        </ul>

        <h2>Security records</h2>
        <p>
          To limit abuse, attempts such as failed sign-ins are counted by IP address, and for sign-ins by email address.
          Server logs record requests and security events, which can include an account number or an IP address.
        </p>

        <h2>Error reports</h2>
        <p>
          When something breaks on a page, your browser tells our server: the kind of error, its technical message, where
          in the website’s code it happened, what kind of page it was (“a profile”, not whose) and the version of the
          website. We don’t include web addresses, your name or anything you typed on purpose; an error’s own message
          could in rare cases repeat a bit of it. Reports arrive like any other request, so your IP address is used to
          limit how many are accepted.
        </p>

        <h2>Other services</h2>
        <ul>
          <li>The website is hosted by Vercel, the server by Render, and the database and photos by Neon.</li>
          <li>
            Posters and backdrops load directly from TMDB, so TMDB sees your IP address. When you search, our server
            sends the search words to TMDB.
          </li>
          <li>
            Trailers come from YouTube’s privacy-enhanced address and load only when you open one. YouTube then receives
            your IP address and applies its own policy.
          </li>
          <li>
            If error tracking is switched on, error reports from the website and the server go to an error-tracking
            service such as Sentry.
          </li>
          <li>
            Where email is switched on, Brevo delivers verification and password reset messages, so it receives your
            email address.
          </li>
        </ul>

        <h2>Deleting your data</h2>
        <p>
          You can delete reviews, ratings, diary entries and your photo at any time, or delete your whole account under{' '}
          <Link to="/settings/account">Account and security</Link>. A review, diary entry or watchlist film you delete is
          kept for up to a day, so that Undo can bring it back, and is then removed. Deleting the account removes what
          belongs to it. Films you recommended in a group stay there, with any note, without your name. Copies may
          remain for a while in database backups and server logs.
        </p>
      </article>
      <SiteFooter />
    </>
  );
}
