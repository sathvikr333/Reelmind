import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { getGroup } from '../api/groups';
import type { SessionUser } from '../api/auth';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { GroupsOff } from '../components/FeatureOff/FeatureOff';
import { GroupActivity } from '../components/Groups/GroupActivity';
import { GroupFilms } from '../components/Groups/GroupFilms';
import { GroupHeader } from '../components/Groups/GroupHeader';
import { GroupMembers } from '../components/Groups/GroupMembers';
import { GroupSettings } from '../components/Groups/GroupSettings';
import { GroupPageSkeleton } from '../components/Groups/GroupSkeletons';
import { MemberOnly } from '../components/Groups/MemberOnly';
import { useEditable } from '../components/Groups/useEditable';
import { Loading } from '../components/Skeleton/Skeleton';
import { useFeatures } from '../context/featuresContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import type { Group } from '../types/social';
import '../components/Groups/Groups.css';
import '../components/Groups/GroupPage.css';

export function GroupPage() {
  const { id = '', section = 'films' } = useParams();
  const { features } = useFeatures();
  if (!features.groups) return <GroupsOff />;
  return (
    <MemberOnly eyebrow="Watch together" title="Group" invitation="Sign in to see this group.">
      {(user) => <Loader key={`${user.id}:${id}`} id={Number(id)} section={section} user={user} />}
    </MemberOnly>
  );
}

/** null = no such group, or not one you may know about (the server says 404 for both). */
async function load(id: number): Promise<Group | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  try {
    return await getGroup(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

function Loader({ id, section, user }: { id: number; section: string; user: SessionUser }) {
  const group = useEditable(() => load(id), [id]);
  useDocumentTitle(group.status !== 'success' ? null : (group.data?.name ?? 'Not found'));

  if (group.status === 'loading') {
    return (
      <section className="page group-page">
        <Loading what="group">
          <GroupPageSkeleton section={section} />
        </Loading>
      </section>
    );
  }
  if (group.status === 'error') {
    return (
      <section className="page">
        <ErrorState message="Could not load this group." onRetry={group.reload} />
      </section>
    );
  }
  if (!group.data) {
    return (
      <ComingSoon eyebrow="404" title="No such group, or it’s private">
        <p>
          Private groups are only visible to members and people they invite. <Link to="/groups">Back to groups</Link>
        </p>
      </ComingSoon>
    );
  }
  return <View group={group.data} section={section} user={user} onChange={(next) => group.update(() => next)} />;
}

interface ViewProps {
  group: Group;
  section: string;
  user: SessionUser;
  onChange: (group: Group) => void;
}

function View({ group, section, user, onChange }: ViewProps) {
  const manages = group.myRole === 'owner' || group.myRole === 'admin';
  const sections = [
    { key: 'films', label: 'Films' },
    { key: 'watchlist', label: 'Watchlist' },
    { key: 'activity', label: 'Activity' },
    { key: 'members', label: 'Members' },
    ...(manages ? [{ key: 'settings', label: 'Settings' }] : []),
  ];
  const current = sections.some((s) => s.key === section) ? section : 'films';

  return (
    <section className="page group-page">
      <GroupHeader group={group} onChange={onChange} />
      {group.myRole === null ? (
        <p className="note">Films, activity and members are visible to members only.</p>
      ) : (
        <>
          <nav className="group-tabs" aria-label="Group sections">
            {sections.map((s) => (
              <Link
                key={s.key}
                to={`/groups/${group.id}${s.key === 'films' ? '' : `/${s.key}`}`}
                className="group-tabs__tab"
                aria-current={current === s.key ? 'page' : undefined}
              >
                {s.label}
              </Link>
            ))}
          </nav>
          {current === 'films' && <GroupFilms key="recommended" group={group} view="recommended" />}
          {current === 'watchlist' && <GroupFilms key="watchlist" group={group} view="watchlist" />}
          {current === 'activity' && <GroupActivity groupId={group.id} />}
          {current === 'members' && <GroupMembers group={group} me={user.name} onChange={onChange} />}
          {current === 'settings' && <GroupSettings group={group} onChange={onChange} />}
        </>
      )}
    </section>
  );
}
