import { getMyGroups } from '../../api/groups';
import { useAsync } from '../../hooks/useAsync';
import { ErrorState } from '../ErrorState/ErrorState';
import { Loading } from '../Skeleton/Skeleton';
import { GroupCard } from './GroupCard';
import { GroupCardsSkeleton } from './GroupSkeletons';

export function MyGroups() {
  const groups = useAsync(getMyGroups, []);

  if (groups.status === 'loading') {
    return (
      <Loading what="your groups">
        <GroupCardsSkeleton />
      </Loading>
    );
  }
  if (groups.status === 'error') return <ErrorState message="Could not load your groups." onRetry={groups.reload} />;
  if (groups.data.length === 0) {
    return <p className="note">You’re not in any groups yet. Create one, or find one under Discover.</p>;
  }
  return (
    <>
      <h2 className="visually-hidden">Your groups</h2>
      <ul className="group-grid">
        {groups.data.map((group) => (
          <GroupCard key={group.id} group={group} />
        ))}
      </ul>
    </>
  );
}
