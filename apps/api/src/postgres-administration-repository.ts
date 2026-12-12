import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { AuthorizationError } from './auth.js';
import { AdministrationInputError, AdministrationNotFoundError } from './administration.js';
import type {
  AdministrationRepository,
  BranchRecord,
  CreateBranchInput,
  CreateMemberInput,
  MemberRecord,
  UpdateBranchInput,
  UpdateMemberInput
} from './administration.js';
import { ResourceConflictError } from './products.js';
import { hashPassword } from './password-security.js';
import { assertAuthenticatedPostgresTransactionClient, withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';

function quoteSchemaName(schemaName: string): string {
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  return `"${schemaName}"`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapBranch(value: unknown): BranchRecord {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.code !== 'string' ||
    typeof value.timezone !== 'string' ||
    (value.status !== 'active' && value.status !== 'inactive') ||
    typeof value.createdAt !== 'string'
  ) {
    throw new Error('PostgreSQL returned an invalid branch administration record.');
  }
  return {
    id: value.id,
    name: value.name,
    code: value.code,
    timezone: value.timezone,
    status: value.status,
    createdAt: value.createdAt
  };
}

function mapMember(value: unknown): MemberRecord {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.fullName !== 'string' ||
    typeof value.email !== 'string' ||
    typeof value.role !== 'string' ||
    !['owner', 'branch_manager', 'cashier', 'inventory_officer', 'accountant', 'auditor'].includes(value.role) ||
    typeof value.active !== 'boolean' ||
    !Array.isArray(value.branchIds) ||
    value.branchIds.some(branchId => typeof branchId !== 'string') ||
    typeof value.createdAt !== 'string'
  ) {
    throw new Error('PostgreSQL returned an invalid member administration record.');
  }
  return {
    id: value.id,
    fullName: value.fullName,
    email: value.email,
    role: value.role as MemberRecord['role'],
    active: value.active,
    branchIds: value.branchIds,
    createdAt: value.createdAt
  };
}

function mapJsonArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('PostgreSQL returned an invalid administration list.');
  return value;
}

function isUniqueViolation(error: unknown): boolean {
  return isRecord(error) && error.code === '23505';
}

function postgresErrorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined;
}

function mapAdministrationError(error: unknown): never {
  switch (postgresErrorCode(error)) {
    case '42501':
      throw new AuthorizationError();
    case '22023':
      throw new AdministrationInputError('The requested branch or member assignment is invalid.');
    case 'P0002':
      throw new AdministrationNotFoundError('The selected branch or member was not found in this business.');
    case '23514':
      throw new ResourceConflictError('The requested change would remove the last active business branch or owner.');
    default:
      throw error;
  }
}

export class PostgresAdministrationRepository implements AdministrationRepository {
  private readonly schema: string;

  constructor(
    private readonly pool: Pool,
    private readonly user: VerifiedAuthenticatedUser,
    private readonly branchId: string,
    schemaName = 'public',
    private readonly transactionClient?: PostgresTransactionClient
  ) {
    if (!isVerifiedAuthenticatedUser(user)) {
      throw new Error('A middleware-verified identity is required for PostgreSQL administration.');
    }
    if (!user.branchIds.includes(branchId)) {
      throw new AuthorizationError('The authenticated user is not assigned to the selected branch.');
    }
    this.schema = quoteSchemaName(schemaName);
    if (transactionClient) {
      assertAuthenticatedPostgresTransactionClient(transactionClient, user, branchId, schemaName);
    }
  }

  async listBranches(actorId: string): Promise<BranchRecord[]> {
    this.assertActor(actorId);
    return this.withTransaction(async client => {
      const result = await client.query<{ result: unknown }>(
        `SELECT ${this.schema}.list_biasharaone_branches($1) AS result`,
        [actorId]
      );
      return mapJsonArray(result.rows[0]?.result).map(mapBranch);
    });
  }

  async createBranch(actorId: string, input: CreateBranchInput): Promise<BranchRecord> {
    this.assertActor(actorId);
    return this.manageBranch(actorId, randomUUID(), input.name, input.code, input.timezone, 'active', true);
  }

  async updateBranch(actorId: string, branchId: string, input: UpdateBranchInput): Promise<BranchRecord> {
    this.assertActor(actorId);
    return this.manageBranch(actorId, branchId, input.name, input.code, input.timezone, input.status, false);
  }

  async listMembers(actorId: string): Promise<MemberRecord[]> {
    this.assertActor(actorId);
    return this.withTransaction(async client => {
      const result = await client.query<{ result: unknown }>(
        `SELECT ${this.schema}.list_biasharaone_members($1) AS result`,
        [actorId]
      );
      return mapJsonArray(result.rows[0]?.result).map(mapMember);
    });
  }

  async createMember(actorId: string, input: CreateMemberInput): Promise<MemberRecord> {
    this.assertActor(actorId);
    const passwordHash = await hashPassword(input.password);
    return this.manageMember(
      actorId,
      randomUUID(),
      input.fullName,
      input.email,
      passwordHash,
      input.role,
      true,
      input.branchIds,
      true
    );
  }

  async updateMember(actorId: string, memberId: string, input: UpdateMemberInput): Promise<MemberRecord> {
    this.assertActor(actorId);
    return this.manageMember(
      actorId, memberId, '', '', null, input.role, input.active, input.branchIds, false
    );
  }

  private async manageBranch(
    actorId: string,
    branchId: string,
    name: string,
    code: string,
    timezone: string,
    status: 'active' | 'inactive',
    create: boolean
  ): Promise<BranchRecord> {
    try {
      return await this.withTransaction(async client => {
        const result = await client.query<{ result: unknown }>(
          `SELECT ${this.schema}.manage_biasharaone_branch($1, $2, $3, $4, $5, $6, $7) AS result`,
          [actorId, branchId, name, code, timezone, status, create]
        );
        return mapBranch(result.rows[0]?.result);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ResourceConflictError('A branch with this code already exists.');
      mapAdministrationError(error);
    }
  }

  private async manageMember(
    actorId: string,
    memberId: string,
    fullName: string,
    email: string,
    passwordHash: string | null,
    role: string,
    active: boolean,
    branchIds: string[],
    create: boolean
  ): Promise<MemberRecord> {
    try {
      return await this.withTransaction(async client => {
        const result = await client.query<{ result: unknown }>(
          `SELECT ${this.schema}.manage_biasharaone_member($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result`,
          [actorId, memberId, fullName, email, passwordHash, role, active, branchIds, create]
        );
        return mapMember(result.rows[0]?.result);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ResourceConflictError('A user with this email already exists.');
      mapAdministrationError(error);
    }
  }

  private withTransaction<T>(operation: (client: PostgresTransactionClient) => Promise<T>): Promise<T> {
    if (this.transactionClient) {
      return operation(this.transactionClient).catch(mapAdministrationError);
    }
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool,
      this.user,
      this.branchId,
      async client => {
        try {
          return await operation(client);
        } catch (error) {
          mapAdministrationError(error);
        }
      },
      { schemaName: this.schema.slice(1, -1) }
    );
  }

  private assertActor(actorId: string): void {
    if (actorId !== this.user.id) {
      throw new AuthorizationError('The administrative actor does not match the authenticated identity.');
    }
  }
}
