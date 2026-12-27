/* In-site notifications (backend/app/routers/notifications.py). */
import type { Notification, NotificationKind } from '../types/social';
import { apiGet, apiRequest } from './client';
import { toPerson, type PersonDto } from './people';
import { toFilm, type FilmBriefDto } from './users';

export interface NotificationPage {
  items: Notification[];
  nextCursor: string | null;
  unread: number;
}

interface NotificationDto {
  id: number;
  kind: NotificationKind;
  actor: PersonDto;
  group: { id: number; name: string } | null;
  movie: FilmBriefDto | null;
  created_at: string;
  read: boolean;
}

export async function getNotifications(cursor?: string | null): Promise<NotificationPage> {
  const page = await apiGet<{ items: NotificationDto[]; next_cursor: string | null; unread: number }>(
    '/me/notifications',
    { cursor },
  );
  return {
    items: page.items.map((d) => ({
      id: d.id,
      kind: d.kind,
      actor: toPerson(d.actor),
      group: d.group,
      film: d.movie && toFilm(d.movie),
      createdAt: d.created_at,
      read: d.read,
    })),
    nextCursor: page.next_cursor,
    unread: page.unread,
  };
}

/** Mark everything up to and including this id as read (newer ones stay unread). */
export const markNotificationsRead = (upTo: number) =>
  apiRequest<void>(`/me/notifications/read?up_to=${upTo}`, { method: 'POST' });
