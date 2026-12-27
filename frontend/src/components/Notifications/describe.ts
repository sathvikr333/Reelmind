import type { Notification } from '../../types/social';

/** A notification as a plain sentence, and where it leads. */
export function describe(n: Notification): { text: string; to: string } {
  const who = n.actor.displayName || n.actor.username;
  const film = n.film?.title ?? 'a film';
  const group = n.group?.name ?? 'a group';
  const groupPath = n.group ? `/groups/${n.group.id}` : '/groups';
  switch (n.kind) {
    case 'connection_request':
      return { text: `${who} wants to connect with you.`, to: '/connections' };
    case 'connection_accepted':
      return { text: `${who} accepted your connection request.`, to: `/u/${n.actor.username}` };
    case 'group_invite':
      return { text: `${who} invited you to join ${group}.`, to: '/groups/invitations' };
    case 'group_recommendation':
      return { text: `${who} recommended ${film} in ${group}.`, to: groupPath };
    case 'group_activity':
      return { text: `${who} added ${film} to the ${group} watchlist.`, to: n.group ? `${groupPath}/watchlist` : groupPath };
  }
}
