export type PolicyActor = { companyId: string; memberId: string; role: 'admin' | 'manager' | 'member' };
export type ManagedMember = { companyId: string; id: string; managerId: string | null };

export function canManageMember(actor: PolicyActor, target: ManagedMember) {
  if (actor.companyId !== target.companyId) return false;
  return actor.role === 'admin' || (actor.role === 'manager' && target.managerId === actor.memberId);
}
