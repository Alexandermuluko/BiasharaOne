import { z } from 'zod';
import { businessPermissions } from './authorization.js';

export const customPermissionKeys = [
  'business:admin',
  'users:manage',
  'roles:manage',
  'branches:manage',
  'catalogue:manage',
  'inventory:manage',
  'purchasing:manage',
  'pos:manage',
  'financial:read',
  'customer:manage',
  'members:invite',
  ...businessPermissions
] as const;

export const createCustomRoleSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).default(''),
  permissions: z.array(z.enum(customPermissionKeys)).min(1).max(customPermissionKeys.length).refine(
    values => new Set(values).size === values.length,
    'Permission keys must be unique.'
  )
}).strict();

export const updateCustomRoleSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).default(''),
  active: z.boolean(),
  permissions: z.array(z.enum(customPermissionKeys)).min(1).max(customPermissionKeys.length).refine(
    values => new Set(values).size === values.length,
    'Permission keys must be unique.'
  )
}).strict();

export interface CustomRoleRecord {
  id: string;
  name: string;
  description: string;
  active: boolean;
  permissions: string[];
  createdAt: string;
}

export interface CustomRoleAssignmentRecord {
  roleId: string;
  roleName: string;
  roleActive: boolean;
  branchIds: string[];
}

export interface CustomRoleRepository {
  list(actorId: string): Promise<CustomRoleRecord[]>;
  create(actorId: string, input: z.infer<typeof createCustomRoleSchema>): Promise<CustomRoleRecord>;
  update(actorId: string, roleId: string, input: z.infer<typeof updateCustomRoleSchema>): Promise<CustomRoleRecord>;
  getMemberAssignment(actorId: string, memberId: string): Promise<CustomRoleAssignmentRecord | null>;
  assignMemberRole(
    actorId: string,
    memberId: string,
    roleId: string,
    branchIds: string[]
  ): Promise<CustomRoleAssignmentRecord>;
  revokeMemberRole(actorId: string, memberId: string): Promise<void>;
}

export const assignCustomRoleSchema = z.object({
  roleId: z.string().trim().min(1).max(64),
  branchIds: z.array(z.string().trim().min(1).max(64)).max(100).default([]).refine(
    values => new Set(values).size === values.length,
    'Branch restrictions must be unique.'
  )
}).strict();

export class CustomRoleAssignmentInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomRoleAssignmentInputError';
  }
}

export class CustomRoleAssignmentNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomRoleAssignmentNotFoundError';
  }
}
