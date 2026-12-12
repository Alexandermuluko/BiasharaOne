import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { AuthorizationError } from './auth.js';
import {
  CustomRoleAssignmentInputError,
  CustomRoleAssignmentNotFoundError,
  type CustomRoleAssignmentRecord,
  type CustomRoleRecord,
  type CustomRoleRepository
} from './custom-roles.js';
import { withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';

export class PostgresCustomRoleRepository implements CustomRoleRepository {
  constructor(
    private readonly pool: Pool,
    private readonly user: VerifiedAuthenticatedUser,
    private readonly branchId: string,
    private readonly schemaName = 'public'
  ) {
    if (!isVerifiedAuthenticatedUser(user)) throw new Error('A middleware-verified identity is required.');
    if (!user.branchIds.includes(branchId)) throw new AuthorizationError();
  }

  async list(actorId: string): Promise<CustomRoleRecord[]> {
    return this.withTransaction(async client => {
      const result = await client.query<{ result: unknown }>(
        `SELECT "${this.schemaName}".list_biasharaone_custom_roles($1) AS result`,
        [actorId]
      );
      return this.mapList(result.rows[0]?.result);
    });
  }

  async create(actorId: string, input: { name: string; description: string; permissions: string[] }): Promise<CustomRoleRecord> {
    return this.manage(actorId, randomUUID(), input.name, input.description, true, input.permissions, true);
  }

  async update(actorId: string, roleId: string, input: { name: string; description: string; active: boolean; permissions: string[] }): Promise<CustomRoleRecord> {
    return this.manage(actorId, roleId, input.name, input.description, input.active, input.permissions, false);
  }

  async getMemberAssignment(actorId: string, memberId: string): Promise<CustomRoleAssignmentRecord | null> {
    return this.withTransaction(async client => {
      try {
        const result = await client.query<{ result: unknown }>(
          `SELECT "${this.schemaName}".list_biasharaone_member_role_assignment($1,$2) AS result`,
          [actorId, memberId]
        );
        const value = result.rows[0]?.result;
        return value === null ? null : this.mapAssignment(value);
      } catch (error) {
        this.mapAssignmentError(error);
      }
    });
  }

  async assignMemberRole(
    actorId: string,
    memberId: string,
    roleId: string,
    branchIds: string[]
  ): Promise<CustomRoleAssignmentRecord> {
    const assignment = await this.manageAssignment(actorId, memberId, roleId, branchIds, false);
    if (!assignment) throw new Error('PostgreSQL did not return the saved custom role assignment.');
    return assignment;
  }

  async revokeMemberRole(actorId: string, memberId: string): Promise<void> {
    await this.manageAssignment(actorId, memberId, null, [], true);
  }

  private async manageAssignment(
    actorId: string,
    memberId: string,
    roleId: string | null,
    branchIds: string[],
    revoke: boolean
  ): Promise<CustomRoleAssignmentRecord | null> {
    return this.withTransaction(async client => {
      try {
        const result = await client.query<{ result: unknown }>(
          `SELECT "${this.schemaName}".manage_biasharaone_member_role_assignment($1,$2,$3,$4,$5) AS result`,
          [actorId, memberId, roleId, branchIds, revoke]
        );
        const value = result.rows[0]?.result;
        if (revoke) return null;
        return this.mapAssignment(value);
      } catch (error) {
        this.mapAssignmentError(error);
      }
    });
  }

  private async manage(
    actorId: string,
    roleId: string,
    name: string,
    description: string,
    active: boolean,
    permissions: string[],
    create: boolean
  ): Promise<CustomRoleRecord> {
    return this.withTransaction(async client => {
      const result = await client.query<{ result: unknown }>(
        `SELECT "${this.schemaName}".manage_biasharaone_custom_role($1,$2,$3,$4,$5,$6,$7) AS result`,
        [actorId, roleId, name, description, active, permissions, create]
      );
      return this.mapRecord(result.rows[0]?.result);
    });
  }

  private withTransaction<T>(operation: (client: PostgresTransactionClient) => Promise<T>): Promise<T> {
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool,
      this.user,
      this.branchId,
      operation,
      { schemaName: this.schemaName }
    );
  }

  private mapList(value: unknown): CustomRoleRecord[] {
    if (!Array.isArray(value)) throw new Error('PostgreSQL returned an invalid role list.');
    return value.map(entry => this.mapRecord(entry));
  }

  private mapRecord(value: unknown): CustomRoleRecord {
    if (typeof value !== 'object' || value === null) throw new Error('PostgreSQL returned an invalid role.');
    const record = value as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      typeof record.name !== 'string' ||
      typeof record.description !== 'string' ||
      typeof record.active !== 'boolean' ||
      !Array.isArray(record.permissions) ||
      typeof record.createdAt !== 'string'
    ) throw new Error('PostgreSQL returned an invalid role.');
    return {
      id: record.id,
      name: record.name,
      description: record.description,
      active: record.active,
      permissions: record.permissions as string[],
      createdAt: record.createdAt
    };
  }

  private mapAssignment(value: unknown): CustomRoleAssignmentRecord {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('roleId' in value) ||
      !('roleName' in value) ||
      !('roleActive' in value) ||
      !('branchIds' in value)
    ) throw new Error('PostgreSQL returned an invalid custom role assignment.');
    const assignment = value as Record<string, unknown>;
    if (
      typeof assignment.roleId !== 'string' ||
      typeof assignment.roleName !== 'string' ||
      typeof assignment.roleActive !== 'boolean' ||
      !Array.isArray(assignment.branchIds) ||
      assignment.branchIds.some(branchId => typeof branchId !== 'string')
    ) throw new Error('PostgreSQL returned an invalid custom role assignment.');
    return {
      roleId: assignment.roleId,
      roleName: assignment.roleName,
      roleActive: assignment.roleActive,
      branchIds: assignment.branchIds
    };
  }

  private mapAssignmentError(error: unknown): never {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      if (error.code === '42501') throw new AuthorizationError();
      if (error.code === '22023') {
        throw new CustomRoleAssignmentInputError('The selected custom role or branch restriction is invalid.');
      }
      if (error.code === 'P0002') {
        throw new CustomRoleAssignmentNotFoundError('The selected member or active custom role was not found.');
      }
    }
    throw error;
  }
}
