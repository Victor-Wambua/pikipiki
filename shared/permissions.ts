export const ROLES = ['rider', 'agent', 'manager', 'auditor'] as const;
export type Role = (typeof ROLES)[number];

/**
 * What each role may do. The server checks these on every request (`perm` in server/app.ts); the web app only
 * reads the same table to decide what to show. A rider is additionally limited to their own contracts: see
 * `server/domain/scope.ts`. An auditor can read everything a manager can read and change nothing.
 */
export const PERMISSIONS = {
  'dashboard.view': ['manager', 'auditor'],
  'contract.view': ['agent', 'manager', 'auditor'],
  'contract.create': ['agent', 'manager'],
  'rider.manage': ['agent', 'manager'],
  'setup.manage': ['manager'],
  'pay.start': ['rider', 'agent', 'manager'],
  'pay.desk': ['agent', 'manager'],
  'offday.request': ['rider', 'agent', 'manager'],
  'offday.decide': ['agent', 'manager'],
  'reschedule.request': ['rider', 'agent', 'manager'],
  'reschedule.decide': ['manager'],
  'compliance.record': ['agent', 'manager'],
  'follow.record': ['agent', 'manager'],
  'default.open': ['agent', 'manager'],
  'default.propose': ['agent', 'manager'],
  'default.approve': ['manager'],
  'fee.waive': ['manager'],
  'bike.swap': ['manager'],
  'contract.cancel': ['manager'],
  'reminder.edit': ['manager'],
  'exception.view': ['agent', 'manager', 'auditor'],
  'exception.resolve': ['manager'],
  'reminder.view': ['agent', 'manager', 'auditor'],
  'audit.view': ['manager', 'auditor'],
  'clock.set': ['manager'],
  'day.run': ['manager'],
  'rider.self': ['rider'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const ROLE_LABEL: Record<Role, string> = {
  rider: 'Rider',
  agent: 'Agent',
  manager: 'Manager',
  auditor: 'Auditor',
};
