import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ServiceStatus } from '@prisma/client';
import type { InvoiceStatus, Prisma, UserRole } from '@prisma/client';
import { hasPermission } from '../common/permissions.js';

/**
 * Job card lifecycle rules. Pure (no I/O) so they can be unit tested and shared
 * by every module that moves a job card between states.
 *
 * PENDING → INSPECTION → AWAITING_APPROVAL → APPROVED → IN_PROGRESS → QUALITY_CHECK
 * → COMPLETED → READY_FOR_DELIVERY → DELIVERED, with ON_HOLD, rework and
 * cancellation branches.
 */
export const TRANSITIONS: Record<ServiceStatus, readonly ServiceStatus[]> = {
  PENDING: ['INSPECTION', 'CANCELLED'],
  INSPECTION: ['AWAITING_APPROVAL', 'CANCELLED'],
  AWAITING_APPROVAL: ['APPROVED', 'INSPECTION', 'CANCELLED'],
  APPROVED: ['IN_PROGRESS', 'ON_HOLD', 'CANCELLED'],
  IN_PROGRESS: ['ON_HOLD', 'QUALITY_CHECK', 'CANCELLED'],
  ON_HOLD: ['IN_PROGRESS', 'CANCELLED'],
  QUALITY_CHECK: ['COMPLETED', 'IN_PROGRESS'],
  COMPLETED: ['READY_FOR_DELIVERY'],
  READY_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export const STATUS_LABELS: Record<ServiceStatus, string> = {
  PENDING: 'Checked in',
  INSPECTION: 'Inspection',
  AWAITING_APPROVAL: 'Awaiting approval',
  APPROVED: 'Approved',
  IN_PROGRESS: 'In progress',
  ON_HOLD: 'On hold',
  QUALITY_CHECK: 'Quality check',
  COMPLETED: 'Completed',
  READY_FOR_DELIVERY: 'Ready for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const statusLabel = (s: ServiceStatus) => STATUS_LABELS[s];

/**
 * Targets that only a dedicated business action may reach, never a plain
 * PATCH /service-orders/:id/status. The value tells the caller what to do instead.
 */
const DEDICATED_TARGETS: Partial<Record<ServiceStatus, string>> = {
  AWAITING_APPROVAL: 'Send an estimate to the customer to request approval',
  APPROVED: "Record the customer's approval on the estimate",
  COMPLETED: 'Pass the quality check to complete the job',
  READY_FOR_DELIVERY: 'Issue the invoice to mark the vehicle ready for delivery',
  DELIVERED: 'Use the deliver action once the invoice is fully paid',
  CANCELLED: 'Use the cancel action and give a reason',
};

/** Specific moves (from>to) that also have a dedicated action. */
const DEDICATED_MOVES: Record<string, string> = {
  'AWAITING_APPROVAL>INSPECTION': 'Reject the estimate or create a revised estimate to reopen the inspection',
  'QUALITY_CHECK>IN_PROGRESS': 'Record a failed quality check to send the job back for rework',
};

export const SYSTEM_ONLY_TARGETS = Object.keys(DEDICATED_TARGETS) as ServiceStatus[];

export const ALL_STATUSES = Object.values(ServiceStatus);
export const CLOSED_STATUSES: ServiceStatus[] = ['DELIVERED', 'CANCELLED'];
export const CANCELLABLE_STATUSES: ServiceStatus[] = [
  'PENDING',
  'INSPECTION',
  'AWAITING_APPROVAL',
  'APPROVED',
  'IN_PROGRESS',
  'ON_HOLD',
];
/** Parts and labour may only change while work is authorised and not yet in QC. */
export const WORK_EDITABLE_STATUSES: ServiceStatus[] = ['APPROVED', 'IN_PROGRESS', 'ON_HOLD'];
export const INSPECTION_EDITABLE_STATUSES: ServiceStatus[] = ['PENDING', 'INSPECTION', 'AWAITING_APPROVAL'];
export const ESTIMATE_EDITABLE_STATUSES: ServiceStatus[] = ['INSPECTION', 'AWAITING_APPROVAL'];
export const ASSIGNABLE_STATUSES: ServiceStatus[] = [
  'PENDING',
  'INSPECTION',
  'AWAITING_APPROVAL',
  'APPROVED',
  'IN_PROGRESS',
  'ON_HOLD',
  'QUALITY_CHECK',
];

export interface WorkflowUser {
  role: UserRole;
  mechanicId: string | null;
}

export interface WorkflowOrder {
  status: ServiceStatus;
  mechanicId: string | null;
  invoice?: { status: InvoiceStatus } | null;
}

export function canTransition(from: ServiceStatus, to: ServiceStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Why a move cannot be made manually, or null when it can. */
export function dedicatedActionFor(from: ServiceStatus, to: ServiceStatus): string | null {
  return DEDICATED_MOVES[`${from}>${to}`] ?? DEDICATED_TARGETS[to] ?? null;
}

/** Moves allowed through PATCH /status, ignoring who is asking. */
export function manualTargets(from: ServiceStatus): ServiceStatus[] {
  return TRANSITIONS[from].filter((to) => dedicatedActionFor(from, to) === null);
}

/** Mechanics may only act on job cards assigned to them; other roles on any. */
export function canActOn(order: { mechanicId: string | null }, user: WorkflowUser): boolean {
  if (user.role !== 'MECHANIC') return true;
  return user.mechanicId !== null && order.mechanicId === user.mechanicId;
}

export function assertCanActOn(order: { mechanicId: string | null }, user: WorkflowUser): void {
  if (!canActOn(order, user)) throw new ForbiddenException('This job is not assigned to you');
}

/** Prisma filter that limits job card queries to what the user may see. */
export function jobScopeFor(user: WorkflowUser): Prisma.ServiceOrderWhereInput {
  if (user.role !== 'MECHANIC') return {};
  // A mechanic login without a linked technician profile sees nothing.
  return user.mechanicId ? { mechanicId: user.mechanicId } : { id: { in: [] } };
}

/** Statuses the user can move this job to through PATCH /status right now. */
export function allowedTransitionsFor(order: WorkflowOrder, user: WorkflowUser): ServiceStatus[] {
  if (!hasPermission(user.role, 'jobs.progress') || !canActOn(order, user)) return [];
  return manualTargets(order.status).filter((to) => to !== 'IN_PROGRESS' || order.mechanicId !== null);
}

/** Throws unless PATCH /status may move the job to `to` for this user. */
export function assertManualTransition(order: WorkflowOrder, to: ServiceStatus, user: WorkflowUser): void {
  if (!hasPermission(user.role, 'jobs.progress')) {
    throw new ForbiddenException('You do not have permission to update job progress');
  }
  assertCanActOn(order, user);
  if (order.status === to) {
    throw new BadRequestException(`The job is already "${statusLabel(to)}"`);
  }
  assertTransition(order.status, to);
  const dedicated = dedicatedActionFor(order.status, to);
  if (dedicated) throw new BadRequestException(dedicated);
  if (to === 'IN_PROGRESS' && !order.mechanicId) {
    throw new BadRequestException('Assign a technician before starting work');
  }
}

/** Throws unless the state machine allows from → to (used by dedicated actions). */
export function assertTransition(from: ServiceStatus, to: ServiceStatus): void {
  if (!canTransition(from, to)) {
    throw new BadRequestException(`Cannot move a job from "${statusLabel(from)}" to "${statusLabel(to)}"`);
  }
}

/** Parts and labour lines may change only on authorised, unfinished work. */
export function assertWorkEditable(
  order: { status: ServiceStatus; mechanicId: string | null },
  user: WorkflowUser,
  what = 'Parts and labour',
): void {
  assertCanActOn(order, user);
  if (!WORK_EDITABLE_STATUSES.includes(order.status)) {
    throw new BadRequestException(
      `${what} can only be changed while the job is approved, in progress or on hold (it is "${statusLabel(order.status)}")`,
    );
  }
}

/** Why the job cannot be cancelled, or null when it can. */
export function cancelBlocker(order: WorkflowOrder): string | null {
  if (!CANCELLABLE_STATUSES.includes(order.status)) {
    return `A job that is "${statusLabel(order.status)}" cannot be cancelled`;
  }
  if (order.invoice && order.invoice.status !== 'CANCELLED') {
    return 'Cancel the invoice before cancelling this job';
  }
  return null;
}

export function canCancel(order: WorkflowOrder, user: WorkflowUser): boolean {
  return hasPermission(user.role, 'jobs.write') && cancelBlocker(order) === null;
}
