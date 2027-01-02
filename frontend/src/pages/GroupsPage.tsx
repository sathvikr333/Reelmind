import { useState } from 'react';
import { Link } from 'react-router-dom';
import { getMyInvitations } from '../api/groups';
import { GroupsOff } from '../components/FeatureOff/FeatureOff';
import { CreateGroupDialog } from '../components/Groups/CreateGroup';
import { DiscoverGroups } from '../components/Groups/DiscoverGroups';
import { Invitations } from '../components/Groups/Invitations';
import { MemberOnly } from '../components/Groups/MemberOnly';
import { MyGroups } from '../components/Groups/MyGroups';
import { useEditable } from '../components/Groups/useEditable';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { useFeatures } from '../context/featuresContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import '../components/Groups/Groups.css';

type Tab = 'mine' | 'discover' | 'invitations';

const TABS: { tab: Tab; to: string; label: string }[] = [
  { tab: 'mine', to: '/groups', label: 'My groups' },
  { tab: 'discover', to: '/groups/discover', label: 'Discover' },
  { tab: 'invitations', to: '/groups/invitations', label: 'Invitations' },
];

export function GroupsPage({ tab }: { tab: Tab }) {
  useDocumentTitle('Groups');
  const { features } = useFeatures();
  if (!features.groups) return <GroupsOff />;
  return (
    <MemberOnly eyebrow="Watch together" title="Groups" invitation="Sign in to swap films with friends in groups.">
      {(user) => <Groups key={user.id} tab={tab} />}
    </MemberOnly>
  );
}

function Groups({ tab }: { tab: Tab }) {
  const [creating, setCreating] = useState(false);
  // Loaded here because the tab shows how many are waiting.
  const invitations = useEditable(getMyInvitations, []);
  const waiting = invitations.data ?? [];

  return (
    <section className="page">
      <PageHeader eyebrow="Watch together" title="Groups">
        <button type="button" className="btn btn--primary groups__create" onClick={() => setCreating(true)}>
          <Icon name="plus" /> Create group
        </button>
      </PageHeader>
      <nav className="group-tabs" aria-label="Groups">
        {TABS.map((t) => (
          <Link key={t.tab} to={t.to} className="group-tabs__tab" aria-current={tab === t.tab ? 'page' : undefined}>
            {t.label}
            {t.tab === 'invitations' && waiting.length > 0 && (
              <span className="group-tabs__count">
                {waiting.length}
                <span className="visually-hidden"> waiting</span>
              </span>
            )}
          </Link>
        ))}
      </nav>
      {tab === 'mine' && <MyGroups />}
      {tab === 'discover' && <DiscoverGroups />}
      {tab === 'invitations' && (
        <Invitations
          status={invitations.status}
          invitations={waiting}
          onRetry={invitations.reload}
          onAnswered={(id) => invitations.update((list) => list.filter((i) => i.group.id !== id))}
        />
      )}
      <CreateGroupDialog open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}
