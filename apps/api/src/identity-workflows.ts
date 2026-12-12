import { z } from 'zod';
import type { VerifiedAuthenticatedUser } from './trusted-identity.js';

const emailSchema = z.string().trim().email().max(254).transform(value => value.toLowerCase());
const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const createInvitationSchema = z.object({
  email: emailSchema,
  fullName: z.string().trim().min(2).max(120).optional(),
  roleId: z.string().trim().min(1).max(64),
  branchIds: z.array(z.string().trim().min(1).max(64)).max(100).default([]).refine(
    values => new Set(values).size === values.length,
    'Branch restrictions must be unique.'
  )
}).strict();

export const acceptInvitationSchema = z.object({
  token: invitationTokenSchema,
  password: z.string().min(12).max(128).optional()
}).strict();

export const passwordRecoveryRequestSchema = z.object({
  email: emailSchema
}).strict();

export const passwordRecoveryConfirmSchema = z.object({
  token: invitationTokenSchema,
  password: z.string().min(12).max(128)
}).strict();

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

export interface InvitationRoleChoice {
  id: string;
  name: string;
  description: string;
  permissions: string[];
}

export interface InvitationBranchChoice {
  id: string;
  name: string;
}

export interface IdentityInvitationRecord {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  roleName: string;
  branchIds: string[];
  status: 'pending' | 'accepted' | 'revoked' | 'expired' | 'delivery_pending' | 'delivery_failed';
  deliveryStatus: 'pending' | 'captured' | 'sent' | 'failed';
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export interface InvitationCreationResult {
  invitation: IdentityInvitationRecord;
  previewToken?: string;
}

export interface InvitationAcceptanceResult {
  user: {
    id: string;
    businessId: string;
    fullName: string;
    email: string;
    role: VerifiedAuthenticatedUser['role'];
    branchIds: string[];
  };
  token?: string;
}

export interface IdentityWorkflowService {
  listAssignableRoles(actor: VerifiedAuthenticatedUser, branchId: string): Promise<InvitationRoleChoice[]>;
  listAssignableBranches(actor: VerifiedAuthenticatedUser, branchId: string): Promise<InvitationBranchChoice[]>;
  createInvitation(
    actor: VerifiedAuthenticatedUser,
    branchId: string,
    input: CreateInvitationInput
  ): Promise<InvitationCreationResult>;
  listInvitations(actor: VerifiedAuthenticatedUser, branchId: string): Promise<IdentityInvitationRecord[]>;
  revokeInvitation(actor: VerifiedAuthenticatedUser, branchId: string, invitationId: string): Promise<void>;
  resendInvitation(
    actor: VerifiedAuthenticatedUser,
    branchId: string,
    invitationId: string
  ): Promise<InvitationCreationResult>;
  acceptInvitation(
    token: string,
    existingUser?: VerifiedAuthenticatedUser,
    password?: string
  ): Promise<InvitationAcceptanceResult>;
  requestPasswordRecovery(email: string, clientIp?: string): Promise<void>;
  confirmPasswordRecovery(token: string, password: string): Promise<'sent' | 'captured' | 'failed'>;
}

export class IdentityInvitationError extends Error {
  constructor(message = 'The invitation is invalid, expired or no longer available.') {
    super(message);
    this.name = 'IdentityInvitationError';
  }
}

export class IdentityInvitationConflictError extends Error {
  constructor(message = 'An active membership or invitation already exists for this email address.') {
    super(message);
    this.name = 'IdentityInvitationConflictError';
  }
}

export class IdentityWorkflowAuthorizationError extends Error {
  constructor() {
    super('You do not have permission to manage invitations for this business and branch.');
    this.name = 'IdentityWorkflowAuthorizationError';
  }
}

export class IdentityWorkflowRateLimitError extends Error {
  constructor() {
    super('The invitation limit was reached. Try again later.');
    this.name = 'IdentityWorkflowRateLimitError';
  }
}

export class PasswordRecoveryError extends Error {
  constructor() {
    super('The recovery link is invalid or expired. Request a new password recovery email.');
    this.name = 'PasswordRecoveryError';
  }
}
