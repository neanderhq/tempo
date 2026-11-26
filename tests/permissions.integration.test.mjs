import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canManageMember } from '../app/lib/policy.ts';

const adminA = { companyId: 'a', memberId: 'admin-a', role: 'admin', managerId: null };
const managerA = { companyId: 'a', memberId: 'manager-a', role: 'manager', managerId: null };
const memberA = { companyId: 'a', memberId: 'member-a', role: 'member', managerId: 'manager-a' };
const memberB = { companyId: 'b', memberId: 'member-b', role: 'member', managerId: null };

test('admin and manager access stays inside their company', () => {
  assert.equal(canManageMember(adminA, { ...memberA, companyId: 'a' }), true);
  assert.equal(canManageMember(adminA, { ...memberB, companyId: 'b' }), false);
  assert.equal(canManageMember(managerA, { ...memberA, companyId: 'a' }), true);
  assert.equal(canManageMember(managerA, { ...memberB, companyId: 'b' }), false);
});

test('members cannot manage records even in their own company', () => {
  assert.equal(canManageMember(memberA, { ...memberA, companyId: 'a' }), false);
});
