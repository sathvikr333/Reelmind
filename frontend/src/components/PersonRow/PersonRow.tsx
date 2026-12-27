import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Person } from '../../types/social';
import { Avatar } from '../Avatar/Avatar';
import './PersonRow.css';

interface PersonRowProps {
  person: Person;
  /** A second line instead of the @handle, e.g. "Asked 3 days ago". */
  detail?: ReactNode;
  /** Buttons on the right. */
  children?: ReactNode;
}

/* One member in a list: picture and name link to their profile. */
export function PersonRow({ person, detail, children }: PersonRowProps) {
  const name = person.displayName || person.username;
  return (
    <div className="person">
      <Link to={`/u/${person.username}`} className="person__link">
        <Avatar name={name} src={person.avatarUrl} size={44} className="person__avatar" />
        <span className="person__text">
          <strong>{name}</strong>
          <small>{detail ?? `@${person.username}`}</small>
        </span>
      </Link>
      {children && <div className="person__actions">{children}</div>}
    </div>
  );
}
