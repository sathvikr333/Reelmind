/*
  Film groups (backend/app/routers/groups.py): members, invitations, shared
  films and the activity feed. A private group you aren't in answers 404.
*/
import type {
  Group,
  GroupEvent,
  GroupEventKind,
  GroupFilm,
  GroupInvitation,
  GroupMember,
  GroupRole,
  GroupVisibility,
  MemberOpinion,
  SentInvitation,
  Vote,
} from '../types/social';
import type { Page } from '../types/user';
import { submissionKeys } from '../utils/idempotency';
import { apiGet, apiRequest, getSessionUserId } from './client';
import { toPerson, type PersonDto } from './people';
import { toFilm, type FilmBriefDto } from './users';

// Same limits as backend/app/models.py.
export const GROUP_NAME_MAX = 60;
export const GROUP_DESCRIPTION_MAX = 500;
export const GROUP_NOTE_MAX = 300;

interface GroupDto {
  id: number;
  name: string;
  description: string | null;
  visibility: GroupVisibility;
  cover_path: string | null;
  cover_movie_id: number | null;
  member_count: number;
  my_role: GroupRole | null;
  invited: boolean;
  created_at: string;
}

const toGroup = (dto: GroupDto): Group => ({
  id: dto.id,
  name: dto.name,
  description: dto.description,
  visibility: dto.visibility,
  coverPath: dto.cover_path,
  coverMovieId: dto.cover_movie_id,
  memberCount: dto.member_count,
  myRole: dto.my_role,
  invited: dto.invited,
  createdAt: dto.created_at,
});

interface PageDto<T> {
  items: T[];
  next_cursor: string | null;
}

export const getMyGroups = async () => (await apiGet<GroupDto[]>('/groups')).map(toGroup);

export async function discoverGroups(q: string, cursor?: string | null): Promise<Page<Group>> {
  const page = await apiGet<PageDto<GroupDto>>('/groups/discover', { q, cursor });
  return { items: page.items.map(toGroup), nextCursor: page.next_cursor };
}

export const getGroup = async (id: number) => toGroup(await apiGet<GroupDto>(`/groups/${id}`));

export interface GroupFields {
  name: string;
  description: string;
  visibility: GroupVisibility;
  coverMovieId: number | null;
}

const toBody = (fields: Partial<GroupFields>) => ({
  name: fields.name,
  description: fields.description,
  visibility: fields.visibility,
  cover_movie_id: fields.coverMovieId,
});

const creating = submissionKeys();
export async function createGroup(fields: GroupFields): Promise<Group> {
  const body = toBody(fields);
  return creating([getSessionUserId(), body], async (idempotencyKey) =>
    toGroup(await apiRequest<GroupDto>('/groups', { method: 'POST', body, idempotencyKey })),
  );
}
/** Only the fields given are changed. */
export const editGroup = async (id: number, fields: Partial<GroupFields>) =>
  toGroup(await apiRequest<GroupDto>(`/groups/${id}`, { method: 'PATCH', body: toBody(fields) }));
export const deleteGroup = (id: number) => apiRequest<void>(`/groups/${id}`, { method: 'DELETE' });

// ---------- members ----------

interface MemberDto {
  person: PersonDto;
  role: GroupRole;
  joined_at: string;
}

const toMember = (dto: MemberDto): GroupMember => ({
  person: toPerson(dto.person),
  role: dto.role,
  joinedAt: dto.joined_at,
});
const memberPath = (id: number, username: string) => `/groups/${id}/members/${encodeURIComponent(username)}`;

export const getMembers = async (id: number) => (await apiGet<MemberDto[]>(`/groups/${id}/members`)).map(toMember);
/** Joins a public group, or accepts your invitation to a private one. */
export const joinGroup = async (id: number) =>
  toGroup(await apiRequest<GroupDto>(`/groups/${id}/join`, { method: 'POST' }));
export const leaveGroup = (id: number) => apiRequest<void>(`/groups/${id}/leave`, { method: 'POST' });
export const removeMember = (id: number, username: string) =>
  apiRequest<void>(memberPath(id, username), { method: 'DELETE' });
export const setRole = async (id: number, username: string, role: 'admin' | 'member') =>
  toMember(await apiRequest<MemberDto>(memberPath(id, username), { method: 'PATCH', body: { role } }));
/** Make another member the owner; you become an admin. */
export const transferGroup = async (id: number, username: string) =>
  toGroup(await apiRequest<GroupDto>(`/groups/${id}/transfer`, { method: 'POST', body: { username } }));

// ---------- invitations ----------

export async function getMyInvitations(): Promise<GroupInvitation[]> {
  const dtos = await apiGet<{ group: GroupDto; invited_by: PersonDto; created_at: string }[]>('/me/group-invitations');
  return dtos.map((d) => ({ group: toGroup(d.group), invitedBy: toPerson(d.invited_by), createdAt: d.created_at }));
}
export const declineInvitation = (id: number) => apiRequest<void>(`/me/group-invitations/${id}`, { method: 'DELETE' });

export async function getSentInvitations(id: number): Promise<SentInvitation[]> {
  const dtos = await apiGet<{ person: PersonDto; invited_by: PersonDto; created_at: string }[]>(
    `/groups/${id}/invitations`,
  );
  return dtos.map((d) => ({ person: toPerson(d.person), invitedBy: toPerson(d.invited_by), createdAt: d.created_at }));
}
export const inviteToGroup = (id: number, username: string) =>
  apiRequest<void>(`/groups/${id}/invitations`, { method: 'POST', body: { username } });
export const withdrawInvitation = (id: number, username: string) =>
  apiRequest<void>(`/groups/${id}/invitations/${encodeURIComponent(username)}`, { method: 'DELETE' });

// ---------- shared films ----------

interface GroupFilmDto {
  id: number;
  movie: FilmBriefDto;
  added_by: PersonDto | null;
  mine: boolean;
  note: string | null;
  recommended: boolean;
  on_watchlist: boolean;
  likes: number;
  dislikes: number;
  my_vote: Vote | null;
  member_rating_avg: number | null;
  member_rating_count: number;
  created_at: string;
}

const toGroupFilm = (dto: GroupFilmDto): GroupFilm => ({
  id: dto.id,
  film: toFilm(dto.movie),
  addedBy: dto.added_by && toPerson(dto.added_by),
  mine: dto.mine,
  note: dto.note,
  recommended: dto.recommended,
  onWatchlist: dto.on_watchlist,
  likes: dto.likes,
  dislikes: dto.dislikes,
  myVote: dto.my_vote,
  memberRatingAvg: dto.member_rating_avg,
  memberRatingCount: dto.member_rating_count,
  createdAt: dto.created_at,
});

export type GroupFilmView = 'recommended' | 'watchlist';

export async function getGroupFilms(id: number, view: GroupFilmView, cursor?: string | null): Promise<Page<GroupFilm>> {
  const page = await apiGet<PageDto<GroupFilmDto>>(`/groups/${id}/movies`, { view, cursor });
  return { items: page.items.map(toGroupFilm), nextCursor: page.next_cursor };
}

const filmPath = (id: number, movieId: number) => `/groups/${id}/movies/${movieId}`;

/** Recommend a film and/or put it on the group's watchlist; what is left out
    stays as it is. Turning both off removes it (both come back false). */
export const shareFilm = async (
  id: number,
  movieId: number,
  change: { recommended?: boolean; onWatchlist?: boolean; note?: string },
) =>
  toGroupFilm(
    await apiRequest<GroupFilmDto>(filmPath(id, movieId), {
      method: 'PUT',
      body: { recommended: change.recommended, on_watchlist: change.onWatchlist, note: change.note },
    }),
  );
export const removeGroupFilm = (id: number, movieId: number) =>
  apiRequest<void>(filmPath(id, movieId), { method: 'DELETE' });

/** Like or dislike a shared film; null takes your vote back. */
export const voteOnFilm = async (id: number, movieId: number, value: Vote | null) =>
  toGroupFilm(
    await apiRequest<GroupFilmDto>(`${filmPath(id, movieId)}/vote`, {
      method: value ? 'PUT' : 'DELETE',
      body: value ? { value } : undefined,
    }),
  );

export async function getOpinions(id: number, movieId: number): Promise<MemberOpinion[]> {
  const dtos = await apiGet<{ person: PersonDto; rating: number | null; review: string | null; has_spoilers: boolean }[]>(
    `${filmPath(id, movieId)}/opinions`,
  );
  return dtos.map((d) => ({
    person: toPerson(d.person),
    rating: d.rating,
    review: d.review,
    hasSpoilers: d.has_spoilers,
  }));
}

export async function getGroupFeed(id: number, cursor?: string | null): Promise<Page<GroupEvent>> {
  const page = await apiGet<
    PageDto<{ id: number; kind: GroupEventKind; actor: PersonDto; movie: FilmBriefDto | null; created_at: string }>
  >(`/groups/${id}/feed`, { cursor });
  return {
    items: page.items.map((d) => ({
      id: d.id,
      kind: d.kind,
      actor: toPerson(d.actor),
      film: d.movie && toFilm(d.movie),
      createdAt: d.created_at,
    })),
    nextCursor: page.next_cursor,
  };
}
