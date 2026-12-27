/* People, connections, groups and notifications (backend/app/schemas.py). */
import type { FilmBrief } from './user';

/** Someone in a list: just enough to show and link them. */
export interface Person {
  username: string;
  displayName: string | null;
  /** Ready to use as an <img src>, or null for initials. */
  avatarUrl: string | null;
}

/** Where you stand with someone. "requested" = you asked; "wants_to_connect" = they did. */
export type Relationship = 'self' | 'none' | 'requested' | 'wants_to_connect' | 'connected';

export interface FoundPerson extends Person {
  relationship: Relationship;
}

export interface ConnectionRequest {
  person: Person;
  requestedAt: string;
}

export interface ConnectionRequests {
  incoming: ConnectionRequest[];
  outgoing: ConnectionRequest[];
}

export type GroupRole = 'owner' | 'admin' | 'member';
export type GroupVisibility = 'public' | 'private';

export interface Group {
  id: number;
  name: string;
  description: string | null;
  visibility: GroupVisibility;
  /** TMDB path of the cover film's backdrop or poster. */
  coverPath: string | null;
  coverMovieId: number | null;
  memberCount: number;
  /** null = you're not a member. */
  myRole: GroupRole | null;
  invited: boolean;
  createdAt: string;
}

export interface GroupMember {
  person: Person;
  role: GroupRole;
  joinedAt: string;
}

/** An invitation you received. */
export interface GroupInvitation {
  group: Group;
  invitedBy: Person;
  createdAt: string;
}

/** An invitation the group sent and nobody answered yet. */
export interface SentInvitation {
  person: Person;
  invitedBy: Person;
  createdAt: string;
}

export type Vote = 'like' | 'dislike';

/** A film shared in a group. */
export interface GroupFilm {
  id: number;
  film: FilmBrief;
  addedBy: Person | null; // null = that account is gone
  mine: boolean;
  note: string | null;
  recommended: boolean;
  onWatchlist: boolean;
  likes: number;
  dislikes: number;
  myVote: Vote | null;
  memberRatingAvg: number | null; // 1-10
  memberRatingCount: number;
  createdAt: string;
}

/** What one member thinks of a film, as far as they share it. */
export interface MemberOpinion {
  person: Person;
  rating: number | null;
  review: string | null;
  hasSpoilers: boolean;
}

export type GroupEventKind = 'created' | 'joined' | 'left' | 'recommended' | 'watchlisted';

export interface GroupEvent {
  id: number;
  kind: GroupEventKind;
  actor: Person;
  film: FilmBrief | null;
  createdAt: string;
}

export type NotificationKind =
  | 'connection_request'
  | 'connection_accepted'
  | 'group_invite'
  | 'group_recommendation'
  | 'group_activity';

export interface Notification {
  id: number;
  kind: NotificationKind;
  actor: Person;
  group: { id: number; name: string } | null;
  film: FilmBrief | null;
  createdAt: string;
  read: boolean;
}
