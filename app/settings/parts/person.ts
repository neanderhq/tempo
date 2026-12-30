import type { Role } from '../../lib/viewer-types';

export type PersonRow = { id: string; name: string | null; email: string | null; role: Role; managerId: string | null; teamId: string | null; timezone: string | null; active: boolean };
export const personName = (person?: Pick<PersonRow, 'name' | 'email'> | null) => person?.name || person?.email || 'Unknown person';
