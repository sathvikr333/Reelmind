import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { Link } from 'react-router-dom';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';

/* Pages that later stages will build out. Each one already has its route. */

export function NotFoundPage() {
  useDocumentTitle('Not found');
  return (
    <ComingSoon eyebrow="404" title="Lost reel">
      <p>
        This page isn’t in our archive. <Link to="/">Back to home</Link>
      </p>
    </ComingSoon>
  );
}
