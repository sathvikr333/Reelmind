import { useState } from 'react';
import type { Group } from '../../types/social';
import { Icon } from '../Icon';
import { memberCount, ROLE_NAMES } from './roles';

interface GroupCoverProps {
  name: string;
  src: string | undefined;
  /** The big one at the top of a group's page: load it first. */
  hero?: boolean;
}

/** The cover film's picture, or a title card when there is none. Decorative. */
export function GroupCover({ name, src, hero = false }: GroupCoverProps) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className="group-cover on-image" aria-hidden="true">
      {src && src !== broken ? (
        <img
          loading={hero ? 'eager' : 'lazy'}
          fetchPriority={hero ? 'high' : undefined}
          src={src}
          alt=""
          onError={() => setBroken(src)}
        />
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
