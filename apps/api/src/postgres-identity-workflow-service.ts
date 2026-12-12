import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Pool, QueryResultRow } from 'pg';
import {
  IdentityInvitationConflictError,
  IdentityInvitationError,
  IdentityWorkflowAuthorizationError,
  IdentityWorkflowRateLimitError,
  PasswordRecoveryError,
  type CreateInvitationInput,
  type IdentityInvitationRecord,
  type IdentityWorkflowService,
  type InvitationBranchChoice,
  type InvitationAcceptanceResult,
  type InvitationCreationResult,
  type InvitationRoleChoice
} from './identity-workflows.js';
import {
  EmailDeliveryError,
  type EmailDeliveryOutcome,
  type EmailDeliveryProvider,
  UnavailableEmailDeliveryProvider
} from './email-delivery.js';
import { hashPassword } from './password-security.js';
import { withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';
import { isBusinessRole } from './authorization.js';

interface JsonResultRow extends QueryResultRow {
  result: unknown;
}

interface PasswordRecoveryIssue {
  issued: boolean;
  deliverGeneric: boolean;
  requestId?: string;
  email?: string;
  fullName?: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function fingerprint(secret: string, scope: string, value: string): string {
  return createHmac('sha256', secret).update(`${scope}:${value}`).digest('hex');
}

function normalizedIp(value?: string): string {
  const address = value?.trim() ?? '';
  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)?.[1];
  const normalized = mapped ?? address;
  return isIP(normalized) === 0 ? '0.0.0.0' : normalized;
}

function mapInvitation(value: unknown): IdentityInvitationRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('PostgreSQL returned an invalid invitation record.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' ||
    typeof record.email !== 'string' ||
    typeof record.fullName !== 'string' ||
    typeof record.roleId !== 'string' ||
    typeof record.roleName !== 'string' ||
    !Array.isArray(record.branchIds) ||
    record.branchIds.some(id => typeof id !== 'string') ||
    !['pending', 'accepted', 'revoked', 'expired', 'delivery_pending', 'delivery_failed'].includes(String(record.status)) ||
    !['pending', 'captured', 'sent', 'failed'].includes(String(record.deliveryStatus)) ||
    typeof record.expiresAt !== 'string' ||
    typeof record.createdAt !== 'string' ||
    (record.acceptedAt !== null && typeof record.acceptedAt !== 'string') ||
    (record.revokedAt !== null && typeof record.revokedAt !== 'string')
  ) {
    throw new Error('PostgreSQL returned an invalid invitation record.');
  }
  return {
    id: record.id,
    email: record.email,
    fullName: record.fullName,
    roleId: record.roleId,
    roleName: record.roleName,
    branchIds: record.branchIds as string[],
    status: record.status as IdentityInvitationRecord['status'],
    deliveryStatus: record.deliveryStatus as IdentityInvitationRecord['deliveryStatus'],
    expiresAt: record.expiresAt,
    createdAt: record.createdAt,
    acceptedAt: record.acceptedAt as string | null,
    revokedAt: record.revokedAt as string | null
  };
}

function mapRoleChoices(value: unknown): InvitationRoleChoice[] {
  if (!Array.isArray(value)) throw new Error('PostgreSQL returned an invalid invitation role list.');
  return value.map(entry => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error('PostgreSQL returned an invalid invitation role.');
    }
    const role = entry as Record<string, unknown>;
    if (
      typeof role.id !== 'string' ||
      typeof role.name !== 'string' ||
      typeof role.description !== 'string' ||
      !Array.isArray(role.permissions) ||
      role.permissions.some(permission => typeof permission !== 'string')
    ) throw new Error('PostgreSQL returned an invalid invitation role.');
    return {
      id: role.id,
      name: role.name,
      description: role.description,
      permissions: role.permissions as string[]
    };
  });
}

function mapBranchChoices(value: unknown): InvitationBranchChoice[] {
  if (!Array.isArray(value)) throw new Error('PostgreSQL returned an invalid invitation branch list.');
  return value.map(entry => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error('PostgreSQL returned an invalid invitation branch.');
    }
    const branch = entry as Record<string, unknown>;
    if (typeof branch.id !== 'string' || typeof branch.name !== 'string') {
      throw new Error('PostgreSQL returned an invalid invitation branch.');
    }
    return { id: branch.id, name: branch.name };
  });
}

function mapAcceptance(value: unknown): InvitationAcceptanceResult['user'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new IdentityInvitationError();
  }
  const user = value as Record<string, unknown>;
  if (
    typeof user.id !== 'string' ||
    typeof user.businessId !== 'string' ||
    typeof user.fullName !== 'string' ||
    typeof user.email !== 'string' ||
    !isBusinessRole(user.role) ||
    !Array.isArray(user.branchIds) ||
    user.branchIds.length === 0 ||
    user.branchIds.some(branchId => typeof branchId !== 'string')
  ) throw new Error('PostgreSQL returned an invalid accepted user.');
  return {
    id: user.id,
    businessId: user.businessId,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    branchIds: user.branchIds as string[]
  };
}

function mapDatabaseError(error: unknown): never {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const databaseError = error as { code?: unknown; message?: unknown };
    if (databaseError.code === '42501') throw new IdentityWorkflowAuthorizationError();
    if (databaseError.code === 'P0002') throw new IdentityInvitationError();
    if (databaseError.code === 'P0001' && databaseError.message === 'IDENTITY_INVITATION_CONFLICT') {
      throw new IdentityInvitationConflictError();
    }
    if (databaseError.code === 'P0001' && databaseError.message === 'IDENTITY_INVITATION_RATE_LIMITED') {
      throw new IdentityWorkflowRateLimitError();
    }
  }
  throw error;
}

export interface PostgresIdentityWorkflowOptions {
  schemaName?: string;
  rateLimitSecret: string;
  invitationTtlHours?: number;
  recoveryTtlMinutes?: number;
}

export class PostgresIdentityWorkflowService implements IdentityWorkflowService {
  private readonly schema: string;
  private readonly schemaName: string;
  private readonly invitationTtlHours: number;
  private readonly recoveryTtlMinutes: number;

  constructor(
    private readonly pool: Pool,
    private readonly emailProvider: EmailDeliveryProvider,
    private readonly options: PostgresIdentityWorkflowOptions
  ) {
    const schemaName = options.schemaName ?? 'public';
    if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) throw new Error('Invalid PostgreSQL schema name.');
    if (options.rateLimitSecret.length < 16) throw new Error('A stable identity rate-limit secret is required.');
    this.schemaName = schemaName;
    this.schema = `"${schemaName}"`;
    this.invitationTtlHours = options.invitationTtlHours ?? 72;
    this.recoveryTtlMinutes = options.recoveryTtlMinutes ?? 60;
  }

  async listAssignableRoles(actor: VerifiedAuthenticatedUser, branchId: string): Promise<InvitationRoleChoice[]> {
    return this.withActor(actor, branchId, async client => {
      try {
        const result = await client.query<JsonResultRow>(
          `SELECT ${this.schema}.list_biasharaone_invitation_roles($1) AS result`,
          [actor.id]
        );
        return mapRoleChoices(result.rows[0]?.result);
      } catch (error) {
        return mapDatabaseError(error);
      }
    });
  }

  async listAssignableBranches(actor: VerifiedAuthenticatedUser, branchId: string): Promise<InvitationBranchChoice[]> {
    return this.withActor(actor, branchId, async client => {
      try {
        const result = await client.query<JsonResultRow>(
          `SELECT ${this.schema}.list_biasharaone_invitation_branches($1) AS result`,
          [actor.id]
        );
        return mapBranchChoices(result.rows[0]?.result);
      } catch (error) {
        return mapDatabaseError(error);
      }
    });
  }

  async createInvitation(
    actor: VerifiedAuthenticatedUser,
    branchId: string,
    input: CreateInvitationInput
  ): Promise<InvitationCreationResult> {
    const token = randomBytes(32).toString('base64url');
    const invitationId = randomUUID();
    const fullName = input.fullName ?? this.defaultInviteeName(input.email);
    const expiresAt = new Date(Date.now() + this.invitationTtlHours * 60 * 60 * 1000).toISOString();
    const invitation = await this.withActor(actor, branchId, async client => {
      try {
        const result = await client.query<JsonResultRow>(
          `SELECT ${this.schema}.create_biasharaone_invitation($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
          [actor.id, invitationId, input.email, fullName, input.roleId, hashToken(token), expiresAt, input.branchIds]
        );
        return mapInvitation(result.rows[0]?.result);
      } catch (error) {
        return mapDatabaseError(error);
      }
    });
    return this.deliverInvitation(actor, branchId, invitation, token);
  }

  async listInvitations(actor: VerifiedAuthenticatedUser, branchId: string): Promise<IdentityInvitationRecord[]> {
    return this.withActor(actor, branchId, async client => {
      try {
        const result = await client.query<JsonResultRow>(
          `SELECT ${this.schema}.list_biasharaone_invitations($1) AS result`,
          [actor.id]
        );
        if (!Array.isArray(result.rows[0]?.result)) throw new Error('PostgreSQL returned an invalid invitation list.');
        return (result.rows[0]?.result as unknown[]).map(mapInvitation);
      } catch (error) {
        return mapDatabaseError(error);
      }
    });
  }

  async revokeInvitation(actor: VerifiedAuthenticatedUser, branchId: string, invitationId: string): Promise<void> {
    await this.withActor(actor, branchId, async client => {
      try {
        await client.query(
          `SELECT ${this.schema}.revoke_biasharaone_invitation($1,$2)`,
          [actor.id, invitationId]
        );
      } catch (error) {
        mapDatabaseError(error);
      }
    });
  }

  async resendInvitation(
    actor: VerifiedAuthenticatedUser,
    branchId: string,
    invitationId: string
  ): Promise<InvitationCreationResult> {
    const token = randomBytes(32).toString('base64url');
    const newId = randomUUID();
    const expiresAt = new Date(Date.now() + this.invitationTtlHours * 60 * 60 * 1000).toISOString();
    const invitation = await this.withActor(actor, branchId, async client => {
      try {
        const result = await client.query<JsonResultRow>(
          `SELECT ${this.schema}.prepare_biasharaone_invitation_resend($1,$2,$3,$4,$5) AS result`,
          [actor.id, invitationId, newId, hashToken(token), expiresAt]
        );
        return mapInvitation(result.rows[0]?.result);
      } catch (error) {
        return mapDatabaseError(error);
      }
    });
    return this.deliverInvitation(actor, branchId, invitation, token);
  }

  async acceptInvitation(
    token: string,
    existingUser?: VerifiedAuthenticatedUser,
    password?: string
  ): Promise<InvitationAcceptanceResult> {
    if (existingUser && !isVerifiedAuthenticatedUser(existingUser)) throw new IdentityInvitationError();
    if (existingUser && password !== undefined) throw new IdentityInvitationError();
    if (!existingUser && password === undefined) throw new IdentityInvitationError('Enter a password to finish creating your account.');
    const sessionToken = existingUser ? undefined : randomBytes(32).toString('base64url');
    const passwordHash = password === undefined ? null : await hashPassword(password);
    const result = await this.pool.query<JsonResultRow>(
      `SELECT ${this.schema}.accept_biasharaone_invitation($1,$2,$3,$4,$5) AS result`,
      [
        hashToken(token),
        existingUser?.id ?? null,
        existingUser ? null : randomUUID(),
        passwordHash,
        sessionToken ? hashToken(sessionToken) : null
      ]
    );
    const user = mapAcceptance(result.rows[0]?.result);
    return {
      user,
      ...(sessionToken ? { token: sessionToken } : {})
    };
  }

  async requestPasswordRecovery(email: string, clientIp?: string): Promise<void> {
    const token = randomBytes(32).toString('base64url');
    const normalizedEmail = email.trim().toLowerCase();
    const result = await this.pool.query<JsonResultRow>(
      `SELECT ${this.schema}.request_biasharaone_password_recovery($1,$2,$3,$4,$5) AS result`,
      [
        normalizedEmail,
        hashToken(token),
        new Date(Date.now() + this.recoveryTtlMinutes * 60 * 1000).toISOString(),
        fingerprint(this.options.rateLimitSecret, 'ip', normalizedIp(clientIp)),
        fingerprint(this.options.rateLimitSecret, 'email', normalizedEmail)
      ]
    );
    const issue = this.mapRecoveryIssue(result.rows[0]?.result);
    if (issue.issued && (!issue.requestId || !issue.email)) {
      throw new Error('PostgreSQL returned an incomplete password recovery request.');
    }
    if (!issue.issued && !issue.deliverGeneric) return;
    try {
      const delivery = await this.emailProvider.send({
        to: issue.email ?? normalizedEmail,
        subject: 'Reset your BiasharaOne password',
        text: issue.issued
          ? `Use this one-time password recovery token in BiasharaOne: ${token}\n\nIt expires in ${this.recoveryTtlMinutes} minutes. If you did not request this, ignore this message.`
          : 'A password recovery request was received for this address. If an account exists and recovery is available, instructions will be sent separately. If not, no action is needed.'
      });
      if (issue.issued) {
        await this.pool.query(
          `SELECT ${this.schema}.update_biasharaone_recovery_delivery($1,$2,NULL)`,
          [hashToken(token), delivery]
        );
      }
    } catch (error) {
      if (issue.issued) {
        await this.pool.query(
          `SELECT ${this.schema}.update_biasharaone_recovery_delivery($1,'failed',$2)`,
          [hashToken(token), this.deliveryErrorCode(error)]
        );
      }
    }
  }

  async confirmPasswordRecovery(token: string, password: string): Promise<'sent' | 'captured' | 'failed'> {
    const tokenHash = hashToken(token);
    const passwordHash = await hashPassword(password);
    const result = await this.pool.query<JsonResultRow>(
      `SELECT ${this.schema}.complete_biasharaone_password_recovery($1,$2) AS result`,
      [tokenHash, passwordHash]
    );
    const notificationValue = result.rows[0]?.result;
    if (typeof notificationValue !== 'object' || notificationValue === null || Array.isArray(notificationValue)) {
      throw new PasswordRecoveryError();
    }
    const notification = notificationValue as Record<string, unknown>;
    if (typeof notification.requestId !== 'string' || typeof notification.email !== 'string') {
      throw new PasswordRecoveryError();
    }
    try {
      const delivery = await this.emailProvider.send({
        to: notification.email,
        subject: 'Your BiasharaOne password was changed',
        text: 'Your BiasharaOne password was just changed. If you did not make this change, contact your business administrator immediately.'
      });
      await this.pool.query(
        `SELECT ${this.schema}.update_biasharaone_recovery_notification($1,$2)`,
        [tokenHash, delivery]
      );
      return delivery;
    } catch {
      await this.pool.query(
        `SELECT ${this.schema}.update_biasharaone_recovery_notification($1,'failed')`,
        [tokenHash]
      );
      return 'failed';
    }
  }

  private async deliverInvitation(
    actor: VerifiedAuthenticatedUser,
    branchId: string,
    invitation: IdentityInvitationRecord,
    token: string
  ): Promise<InvitationCreationResult> {
    try {
      const delivery = await this.emailProvider.send({
        to: invitation.email,
        subject: 'You are invited to BiasharaOne',
        text: `${invitation.fullName}, you have been invited to join a business on BiasharaOne.\n\nOpen BiasharaOne and enter this one-time invitation token: ${token}\n\nThe token expires at ${invitation.expiresAt}.`
      });
      await this.withActor(actor, branchId, async client => {
        await client.query(
          `SELECT ${this.schema}.finalize_biasharaone_invitation_delivery($1,$2,$3)`,
          [actor.id, invitation.id, delivery]
        );
      });
      return {
        invitation: { ...invitation, status: 'pending', deliveryStatus: delivery },
        ...(delivery === 'captured' ? { previewToken: token } : {})
      };
    } catch (error) {
      await this.withActor(actor, branchId, async client => {
        await client.query(
          `SELECT ${this.schema}.fail_biasharaone_invitation_delivery($1,$2,$3)`,
          [actor.id, invitation.id, this.deliveryErrorCode(error)]
        );
      });
      if (error instanceof EmailDeliveryError) throw error;
      throw new EmailDeliveryError('The invitation could not be finalized after delivery. Resend it to generate a fresh token.');
    }
  }

  private async withActor<T>(
    actor: VerifiedAuthenticatedUser,
    branchId: string,
    operation: (client: PostgresTransactionClient) => Promise<T>
  ): Promise<T> {
    if (!isVerifiedAuthenticatedUser(actor) || !actor.branchIds.includes(branchId)) {
      throw new IdentityWorkflowAuthorizationError();
    }
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool,
      actor,
      branchId,
      operation,
      { schemaName: this.schemaName }
    );
  }

  private mapRecoveryIssue(value: unknown): PasswordRecoveryIssue {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('PostgreSQL returned an invalid password recovery result.');
    }
    const result = value as Record<string, unknown>;
    if (typeof result.issued !== 'boolean' || typeof result.deliverGeneric !== 'boolean') {
      throw new Error('PostgreSQL returned an invalid password recovery result.');
    }
    if (!result.issued) return { issued: false, deliverGeneric: result.deliverGeneric };
    if (typeof result.requestId !== 'string' || typeof result.email !== 'string') {
      throw new Error('PostgreSQL returned an invalid password recovery result.');
    }
    return {
      issued: true,
      deliverGeneric: false,
      requestId: result.requestId,
      email: result.email,
      ...(typeof result.fullName === 'string' ? { fullName: result.fullName } : {})
    };
  }

  private deliveryErrorCode(error: unknown): string {
    if (this.emailProvider instanceof UnavailableEmailDeliveryProvider) return 'provider_unavailable';
    if (error instanceof EmailDeliveryError) return 'provider_rejected';
    return 'network_error';
  }

  private defaultInviteeName(email: string): string {
    const localPart = email.split('@', 1)[0]?.trim() ?? '';
    return localPart.length >= 2 ? localPart.slice(0, 120) : 'New member';
  }
}
