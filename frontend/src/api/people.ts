/*
  Member search, connections and blocks (backend/app/routers/users.py,
  connections.py). The server decides who may see or ask whom; failures that
  have a reason arrive as an ApiError whose message is a sentence.
*/
import type { ConnectionRequests, FoundPerson, Person, Relationship } from '../types/social';
import type { Page } from '../types/user';
import { API_URL, apiGet, apiRequest } from './client';

export interface PersonDto {
  username: string;
  display_name: string | null;
  avatar_url: string | null;
}

/** The API sends a path on itself ("/media/avatars/..."). */
export const pictureUrl = (path: string | null | undefined): string | null => (path ? API_URL + path : null);

export const toPerson = (dto: PersonDto): Person => ({
  username: dto.username,
  displayName: dto.display_name,
  avatarUrl: pictureUrl(dto.avatar_url),
});

const at = (username: string) => encodeURIComponent(username);

export const MIN_SEARCH_LENGTH = 2;

export async function searchPeople(q: string): Promise<FoundPerson[]> {
  const found = await apiGet<(PersonDto & { relationship: Relationship })[]>('/users', { q });
  return found.map((dto) => ({ ...toPerson(dto), relationship: dto.relationship }));
}

/** Someone's connections; your own are getConnections(yourUsername). */
export async function getConnections(username: string, cursor?: string | null): Promise<Page<Person>> {
  const page = await apiGet<{ items: PersonDto[]; next_cursor: string | null }>(`/users/${at(username)}/connections`, {
    cursor,
  });
  return { items: page.items.map(toPerson), nextCursor: page.next_cursor };
}

interface RequestDto {
  person: PersonDto;
  requested_at: string;
}

export async function getConnectionRequests(): Promise<ConnectionRequests> {
  const dto = await apiGet<{ incoming: RequestDto[]; outgoing: RequestDto[] }>('/me/connections/requests');
  const toRequest = (r: RequestDto) => ({ person: toPerson(r.person), requestedAt: r.requested_at });
  return { incoming: dto.incoming.map(toRequest), outgoing: dto.outgoing.map(toRequest) };
}

type Method = 'PUT' | 'POST' | 'DELETE';
const change = async (path: string, method: Method) =>
  (await apiRequest<{ relationship: Relationship }>(path, { method })).relationship;

/** Ask to connect (or accept, if they already asked you). Each returns where you now stand. */
export const connect = (username: string) => change(`/me/connections/${at(username)}`, 'PUT');
export const acceptConnection = (username: string) => change(`/me/connections/${at(username)}/accept`, 'POST');
/** Disconnect, withdraw your request, or decline theirs. */
export const endConnection = (username: string) => change(`/me/connections/${at(username)}`, 'DELETE');

export async function getBlocks(): Promise<Person[]> {
  return (await apiGet<PersonDto[]>('/me/blocks')).map(toPerson);
}
export const block = (username: string) => apiRequest<void>(`/me/blocks/${at(username)}`, { method: 'PUT' });
export const unblock = (username: string) => apiRequest<void>(`/me/blocks/${at(username)}`, { method: 'DELETE' });
