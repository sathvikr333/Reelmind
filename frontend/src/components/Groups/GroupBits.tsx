import { useState } from 'react';
import type { Group } from '../../types/social';
import { Icon } from '../Icon';
import { memberCount, ROLE_NAMES } from './roles';

/** The cover film's picture, or a title card when there is none. Decorative. */
export function GroupCover({ name, src }: { name: string; src: string | undefined }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className="group-cover" aria-hidden="true">
      {src && src !== broken ? (
        <img src={src} alt="" loading="lazy" onError={() => setBroken(src)} />
      ) : (
        <span className="group-cover__initial">{Array.from(name)[0]?.toUpperCase()}</span>
      )}
    </span>
  );
}

/** Visibility (icon AND word), size, and your role if you're in it. */
export function GroupMeta({ group }: { group: Group }) {
  const open = group.visibility === 'public';
  return (
    <span className="group-meta">
      <span>
        <Icon name={open ? 'globe' : 'lock'} /> {open ? 'Public' : 'Private'}
      </span>
      <span>
        <Icon name="users" /> {memberCount(group.memberCount)}
      </span>
      {group.myRole && <span className="group-meta__role">You: {ROLE_NAMES[group.myRole]}</span>}
    </span>
  );
}
