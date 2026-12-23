import { UserRole } from '@prisma/client';

// Single source of truth for role-based access. Controllers declare the
// permission an endpoint needs with @RequirePermissions(); the frontend receives
// the caller's permission list from /auth/me to decide what to show.
export const PERMISSIONS = [
  'dashboard.view',
  'customers.read',
  'customers.write',
  'customers.delete',
  'vehicles.read',
  'vehicles.write',
  'vehicles.delete',
  'bookings.read',
  'bookings.write',
  'jobs.read',
  'jobs.write',
  'jobs.assign',
  'jobs.progress',
  'jobs.qc',
  'jobs.deliver',
  'inspections.read',
  'inspections.write',
  'estimates.read',
  'estimates.write',
  'estimates.approve',
  'catalog.read',
  'catalog.write',
  'inventory.read',
  'inventory.write',
  'purchases.read',
  'purchases.write',
  'staff.read',
  'staff.write',
  'billing.read',
  'billing.write',
  'payments.write',
  'payments.refund',
  'pricing.write',
  'notifications.read',
  'notifications.write',
  'feedback.read',
  'feedback.write',
  'reports.view',
  'users.manage',
  'settings.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  ADMIN: PERMISSIONS,
  SERVICE_ADVISOR: [
    'dashboard.view',
    'customers.read',
    'customers.write',
    'vehicles.read',
    'vehicles.write',
    'bookings.read',
    'bookings.write',
    'jobs.read',
    'jobs.write',
    'jobs.assign',
    'jobs.progress',
    'jobs.qc',
    'jobs.deliver',
    'inspections.read',
    'inspections.write',
    'estimates.read',
    'estimates.write',
    'estimates.approve',
    'catalog.read',
    'inventory.read',
    'staff.read',
    'billing.read',
    'billing.write',
    'notifications.read',
    'notifications.write',
    'feedback.read',
    'feedback.write',
  ],
  MECHANIC: [
    'dashboard.view',
    'customers.read',
    'vehicles.read',
    'jobs.read',
    'jobs.progress',
    'inspections.read',
    'inspections.write',
    'estimates.read',
    'catalog.read',
    'inventory.read',
    'staff.read',
  ],
  ACCOUNTANT: [
    'dashboard.view',
    'customers.read',
    'vehicles.read',
    'bookings.read',
    'jobs.read',
    'estimates.read',
    'catalog.read',
    'inventory.read',
    'purchases.read',
    'purchases.write',
    'staff.read',
    'billing.read',
    'billing.write',
    'payments.write',
    'payments.refund',
    'pricing.write',
    'notifications.read',
    'feedback.read',
    'reports.view',
  ],
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export interface AuthUser {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  mechanicId: string | null;
}
