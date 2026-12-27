import { useState, type ReactNode, type Ref } from 'react';
import { getConnectionRequests, getConnections } from '../api/people';
import { ConnectButton } from '../components/ConnectButton/ConnectButton';
import { MemberSearch } from '../components/Connections/MemberSearch';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { MemberOnly } from '../components/Groups/MemberOnly';
import { useFocusTarget } from '../components/Groups/useFocusTarget';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { PersonRow } from '../components/PersonRow/PersonRow';
import { ShowMore } from '../components/ShowMore/ShowMore';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { usePaged } from '../hooks/usePaged';
import type { Person, Relationship } from '../types/social';
import '../components/Connections/Connections.css';

export function ConnectionsPage() {
  useDocumentTitle('Connections');
  return (
    <MemberOnly eyebrow="Your people" title="Connections" invitation="Sign in to find members and connect with them.">
      {(user) => <Connections key={user.id} username={user.name} />}
    </MemberOnly>
  );
}

type Changes = ReadonlyMap<string, { person: Person; relationship: Relationship }>;

/** The list as loaded, plus and minus what has changed on this page since. */
function current(loaded: Person[], changes: Changes, belongs: Relationship): Person[] {
  const added = [...changes.values()]
    .filter((c) => c.relationship === belongs && !loaded.some((p) => p.username === c.person.username))
    .map((c) => c.person);
  return [...added, ...loaded].filter((p) => (changes.get(p.username)?.relationship ?? belongs) === belongs);
}

const DONE: Partial<Record<Relationship, (name: string) => string>> = {
  connected: (name) => `You are now connected with ${name}.`,
  requested: (name) => `Request sent to ${name}.`,
  none: (name) => `Removed ${name}.`,
};

function Connections({ username }: { username: string }) {
  const requests = useAsync(getConnectionRequests, []);
  const connections = usePaged<Person>((cursor) => getConnections(username, cursor), username);
  // Shared by every list, so accepting someone moves them without refetching.
  const [changes, setChanges] = useState<Changes>(new Map());
  const [said, setSaid] = useState('');

  function change(person: Person, relationship: Relationship) {
    setChanges((previous) => new Map(previous).set(person.username, { person, relationship }));
    setSaid(DONE[relationship]?.(person.displayName || person.username) ?? '');
  }

  const incoming =
    requests.status === 'success' ? current(requests.data.incoming.map((r) => r.person), changes, 'wants_to_connect') : [];
  const outgoing =
    requests.status === 'success' ? current(requests.data.outgoing.map((r) => r.person), changes, 'requested') : [];
  const connected = current(connections.items, changes, 'connected');

  return (
    <section className="page">
      <PageHeader eyebrow="Your people" title="Connections" />
      <p className="visually-hidden" role="status">
        {said}
      </p>
      <div className="connections">
        <MemberSearch known={changes} onChange={change} />

        {requests.status === 'loading' && (
          <>
            <p className="note">Loading requests…</p>
            <WakingNotice />
          </>
        )}
        {requests.status === 'error' && (
          <ErrorState message="Could not load your requests." onRetry={requests.reload} />
        )}
        {requests.status === 'success' && (
          <>
            <People
              title="Requests for you"
              empty="No requests waiting."
              people={incoming}
              relationship="wants_to_connect"
              onChange={change}
              count
            />
            <People
              title="Requests you sent"
              empty="You have no requests waiting for an answer."
              people={outgoing}
              relationship="requested"
              onChange={change}
            />
          </>
        )}

        {connections.status === 'loading' && <p className="note">Loading your connections…</p>}
        {connections.status === 'error' && (
          <ErrorState message="Could not load your connections." onRetry={connections.reload} />
        )}
        {connections.status === 'success' && (
          <People
            title="My connections"
            empty="No connections yet. Search above to find people you know."
            people={connected}
            relationship="connected"
            onChange={change}
          >
            <ShowMore paged={connections} />
          </People>
        )}
      </div>
    </section>
  );
}

interface PeopleProps {
  title: string;
  empty: string;
  people: Person[];
  relationship: Relationship;
  onChange: (person: Person, relationship: Relationship) => void;
  count?: boolean;
  children?: ReactNode;
}

function People({ title, empty, people, relationship, onChange, count, children }: PeopleProps) {
  const [heading, focusHeading] = useFocusTarget();
  return (
    <Panel title={title} headingRef={heading} count={count ? people.length : 0}>
      {people.length === 0 ? (
        <p className="note">{empty}</p>
      ) : (
        <ul className="connections__list">
          {people.map((person) => (
            <li key={person.username}>
              <PersonRow person={person}>
                <ConnectButton
                  username={person.username}
                  name={person.displayName || person.username}
                  relationship={relationship}
                  onChange={(next) => {
                    onChange(person, next);
                    focusHeading(); // this row is about to leave the list
                  }}
                />
              </PersonRow>
            </li>
          ))}
        </ul>
      )}
      {children}
    </Panel>
  );
}

interface PanelProps {
  title: string;
  headingRef: Ref<HTMLHeadingElement>;
  count: number;
  children: ReactNode;
}

function Panel({ title, headingRef, count, children }: PanelProps) {
  return (
    <section className="card-panel" aria-label={title}>
      <h2 ref={headingRef} tabIndex={-1} className="connections__heading">
        {title} {count > 0 && <span className="connections__count">{count}</span>}
      </h2>
      {children}
    </section>
  );
}
