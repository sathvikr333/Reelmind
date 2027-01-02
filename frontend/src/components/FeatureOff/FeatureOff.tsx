import { Link } from 'react-router-dom';
import { PageHeader } from '../PageHeader/PageHeader';

/* What /groups shows while groups are switched off (GET /features). */
export function GroupsOff() {
  return (
    <section className="page">
      <PageHeader eyebrow="Watch together" title="Groups" />
      <div className="card-panel">
        <p>Groups are switched off at the moment. Yours are safe, and come back when groups are switched on again.</p>
        <div className="settings__row">
          <Link to="/" className="btn btn--ghost">
            Back to films
          </Link>
        </div>
      </div>
    </section>
  );
}
