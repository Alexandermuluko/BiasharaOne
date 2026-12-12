import { z } from 'zod';
import { businessRoles, type BusinessRole } from './authorization.js';

export const createBranchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().min(1).max(24),
  timezone: z.string().trim().min(1).max(80).default('Africa/Nairobi')
}).strict();

export const updateBranchSchema = createBranchSchema.extend({
  status: z.enum(['active', 'inactive'])
}).strict();

export const createMemberSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(12).max(128),
  role: z.enum(businessRoles),
  branchIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100).refine(
    branchIds => new Set(branchIds).size === branchIds.length,
    'Branch assignments must be unique.'
  )
}).strict();

export const updateMemberSchema = z.object({
  role: z.enum(businessRoles),
  active: z.boolean(),
  branchIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100).refine(
    branchIds => new Set(branchIds).size === branchIds.length,
    'Branch assignments must be unique.'
  )
}).strict();

export interface BranchRecord {
  id: string;
  name: string;
  code: string;
  timezone: string;
  status: 'active' | 'inactive';
  createdAt: string;
}

export interface MemberRecord {
  id: string;
  fullName: string;
  email: string;
  role: BusinessRole;
  active: boolean;
  branchIds: string[];
  createdAt: string;
}

export type CreateBranchInput = z.infer<typeof createBranchSchema>;
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;
export type CreateMemberInput = z.infer<typeof createMemberSchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

export interface AdministrationRepository {
  listBranches(actorId: string): Promise<BranchRecord[]>;
  createBranch(actorId: string, input: CreateBranchInput): Promise<BranchRecord>;
  updateBranch(actorId: string, branchId: string, input: UpdateBranchInput): Promise<BranchRecord>;
  listMembers(actorId: string): Promise<MemberRecord[]>;
  createMember(actorId: string, input: CreateMemberInput): Promise<MemberRecord>;
  updateMember(actorId: string, memberId: string, input: UpdateMemberInput): Promise<MemberRecord>;
}

export class AdministrationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdministrationInputError';
  }
}

export class AdministrationNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdministrationNotFoundError';
  }
}
