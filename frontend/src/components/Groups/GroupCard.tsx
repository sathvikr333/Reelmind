import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { backdropUrl } from '../../api/images';
import type { Group } from '../../types/social';
import { Tilt } from '../Tilt/Tilt';
import { GroupCover, GroupMeta } from './GroupBits';
import './Groups.css';

/* A group as a small cinema poster. `children` are buttons under it. */
export function GroupCard({ group, children }: { group: Group; children?: ReactNode }) {
  return (
    <li className="group-card">
      <Tilt degrees={5}>
        <Link to={`/groups/${group.id}`} className="group-card__link">
          <GroupCover name={group.name} src={backdropUrl(group.coverPath, 'w780')} />
          <div className="group-card__text on-image">
            <h3 className="group-card__name">{group.name}</h3>
            <GroupMeta group={group} />
          </div>
        </Link>
      </Tilt>
      {group.description && <p className="group-card__description">{group.description}</p>}
      {children && <div className="group-card__actions">{children}</div>}
    </li>
  );
}
