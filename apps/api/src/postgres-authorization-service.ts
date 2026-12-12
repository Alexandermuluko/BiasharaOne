import type { Pool } from 'pg';
import { AuthorizationError } from './auth.js';
import {
  customRoleHasBusinessPermission,
  hasLegacyBusinessPermission,
  isBusinessRole,
  type BusinessPermission
} from './authorization.js';
import {
  withAuthenticatedPostgresBusinessTransaction,
  type PostgresTransactionClient
} from './database/postgres.js';
import type { VerifiedAuthenticatedUser } from './trusted-identity.js';

interface AuthorizationState {
  active: boolean;
  role: VerifiedAuthenticatedUser['role'];
  customRoleAssigned: boolean;
  customRoleActive: boolean;
  permissions: string[] | null;
}

function isInactiveBusinessBranchContext(error: unknown): boolean {
  return error instanceof Error &&
    'code' in error &&
    error.code === 'P0001' &&
    error.message === 'Authenticated user is not assigned to this active business branch';
}

export class PostgresAuthorizationService {
  private readonly schema: string;
  private readonly schemaName: string;

  constructor(private readonly pool: Pool, schemaName = 'public') {
    if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
      throw new Error('Invalid PostgreSQL schema name.');
    }
    this.schema = `"${schemaName}"`;
    this.schemaName = schemaName;
  }

  async hasPermission(
    user: VerifiedAuthenticatedUser,
    branchId: string,
    permission: BusinessPermission,
    transactionClient?: PostgresTransactionClient
  ): Promise<boolean> {
    const state = await this.resolve(user, branchId, transactionClient);
    if (!state?.active) return false;
    if (state.role === 'owner') return true;
    if (state.customRoleAssigned) {
      return state.customRoleActive &&
        state.permissions !== null &&
        customRoleHasBusinessPermission(state.permissions, permission);
    }
    return hasLegacyBusinessPermission(state.role, permission);
  }

  async isBusinessOwner(
    user: VerifiedAuthenticatedUser,
    branchId: string,
    transactionClient?: PostgresTransactionClient
  ): Promise<boolean> {
    const state = await this.resolve(user, branchId, transactionClient);
    return state?.active === true && state.role === 'owner';
  }

  async requirePermission(
    user: VerifiedAuthenticatedUser,
    branchId: string,
    permission: BusinessPermission,
    transactionClient?: PostgresTransactionClient
  ): Promise<void> {
    if (!await this.hasPermission(user, branchId, permission, transactionClient)) {
      throw new AuthorizationError();
    }
  }

  private async resolve(
    user: VerifiedAuthenticatedUser,
    branchId: string,
    transactionClient?: PostgresTransactionClient
  ): Promise<AuthorizationState | null> {
    if (user.businessId.trim() === '' || user.id.trim() === '' || !user.branchIds.includes(branchId)) {
      return null;
    }
    if (transactionClient) {
      const result = await transactionClient.query<{ result: unknown }>(
        `SELECT ${this.schema}.resolve_biasharaone_authorization() AS result`
      );
      return this.mapState(result.rows[0]?.result);
    }
    try {
      return await withAuthenticatedPostgresBusinessTransaction(
        this.pool,
        user,
        branchId,
        async client => {
          const result = await client.query<{ result: unknown }>(
            `SELECT ${this.schema}.resolve_biasharaone_authorization() AS result`
          );
          return this.mapState(result.rows[0]?.result);
        },
        { schemaName: this.schemaName }
      );
    } catch (error) {
      if (isInactiveBusinessBranchContext(error)) return null;
      throw error;
    }
  }

  private mapState(value: unknown): AuthorizationState | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('PostgreSQL returned an invalid authorization state.');
    }
    const state = value as Record<string, unknown>;
    if (
      typeof state.active !== 'boolean' ||
      !isBusinessRole(state.role) ||
      typeof state.customRoleAssigned !== 'boolean' ||
      typeof state.customRoleActive !== 'boolean' ||
      (state.permissions !== null &&
        (!Array.isArray(state.permissions) || state.permissions.some(permission => typeof permission !== 'string')))
    ) {
      throw new Error('PostgreSQL returned an invalid authorization state.');
    }
    return {
      active: state.active,
      role: state.role,
      customRoleAssigned: state.customRoleAssigned,
      customRoleActive: state.customRoleActive,
      permissions: state.permissions as string[] | null
    };
  }
}
