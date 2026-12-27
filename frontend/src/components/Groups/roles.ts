import type { GroupRole } from '../../types/social';

export const ROLE_NAMES: Record<GroupRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };

export const memberCount = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'member' : 'members'}`;
