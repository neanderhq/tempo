export type Role = 'admin' | 'manager' | 'member';
export type Company = {
  id: string; name: string; timezone: string; weekStart: number; cutoffLockDate: string | null; fallbackApproverId: string | null;
  reminderSubmitEnabled: boolean; reminderSubmitWeekday: number; reminderSubmitHour: number; reminderSubmitMinute: number;
  reminderReviewEnabled: boolean; reminderReviewWeekday: number; reminderReviewHour: number; reminderReviewMinute: number;
};
export type Membership = { id: string; role: Role; timezone: string | null; managerId: string | null; notifyDue: boolean; notifyReturned: boolean; notifyReview: boolean };
export type Viewer = {
  user: { id: string; name: string; email: string };
  company: Company; member: Membership; logo: string | null;
  companies: { id: string; name: string; role: Role }[];
};
export type Brand = { name: string; logo: string } | null;
export type Visit =
  | { status: 'ready'; viewer: Viewer; brand: null }
  | { status: 'signed-out'; setupOpen: boolean; empty: boolean; brand: Brand }
  | { status: 'choose'; companies: Viewer['companies']; brand: null }
  | { status: 'no-company'; email: string; brand: null }
  | { status: 'error'; brand: null };

export const roleLabel: Record<Role, string> = { admin: 'Admin', manager: 'Manager', member: 'Member' };
/** People who check other people's weeks. */
export const reviews = (viewer: Pick<Viewer, 'company' | 'member'>) => viewer.member.role !== 'member' || viewer.company.fallbackApproverId === viewer.member.id;
/** The clock this person's days are counted on. */
export const zoneOf = (viewer: Pick<Viewer, 'company' | 'member'>) => viewer.member.timezone ?? viewer.company.timezone;
