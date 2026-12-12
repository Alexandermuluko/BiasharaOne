import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Pool, QueryResultRow } from 'pg';
import { AuthenticationError, type AuthenticatedUser, type AuthService, type AuthSession, type LoginAttemptContext, type LoginInput, type RegistrationAccepted, type SetupOwnerInput } from './auth.js';
import { isBusinessRole } from './authorization.js';
import { derivePassword, hashPassword, PASSWORD_SALT_BYTES } from './password-security.js';
import { ResourceConflictError } from './products.js';

interface PrincipalRow extends QueryResultRow {
  principal: unknown;
}

interface LoginChallengeRow extends QueryResultRow {
  login_challenge: unknown;
}

interface LoginChallenge {
  passwordSalt: string;
  rateLimited: boolean;
}

function quoteSchemaName(schemaName: string): string {
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  return `"${schemaName}"`;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function normalizeClientIp(value?: string): string {
  const address = value?.trim() ?? '';
  const ipv4MappedAddress = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)?.[1];
  const normalized = ipv4MappedAddress ?? address;
  return isIP(normalized) === 0 ? '0.0.0.0' : normalized;
}

function logLoginFailure(email: string, clientIp: string): void {
  console.warn(JSON.stringify({
    event: 'postgres_auth_login_failed',
    emailFingerprint: createHash('sha256').update(email).digest('hex').slice(0, 16),
    clientIpFingerprint: createHash('sha256').update(clientIp).digest('hex').slice(0, 16),
    occurredAt: new Date().toISOString()
  }));
}

function mapAuthenticatedUser(value: unknown): AuthenticatedUser {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('id' in value) ||
    !('businessId' in value) ||
    !('fullName' in value) ||
    !('email' in value) ||
    !('role' in value) ||
    !('branchIds' in value)
  ) {
    throw new Error('PostgreSQL returned an invalid authenticated principal.');
  }

  const principal = value as Record<string, unknown>;
  if (
    typeof principal.id !== 'string' ||
    typeof principal.businessId !== 'string' ||
    typeof principal.fullName !== 'string' ||
    typeof principal.email !== 'string' ||
    !isBusinessRole(principal.role) ||
    !Array.isArray(principal.branchIds) ||
    principal.branchIds.length === 0 ||
    principal.branchIds.some(branchId => typeof branchId !== 'string' || branchId.trim() === '') ||
    new Set(principal.branchIds).size !== principal.branchIds.length
  ) {
    throw new Error('PostgreSQL returned an invalid authenticated principal.');
  }

  return {
    id: principal.id,
    businessId: principal.businessId,
    fullName: principal.fullName,
    email: principal.email,
    role: principal.role,
    branchIds: principal.branchIds
  };
}

function mapRegistrationError(error: unknown): never {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
    if ('constraint' in error && error.constraint === 'local_setup_pkey') {
      throw new ResourceConflictError('BiasharaOne has already been set up on this device.');
    }
  }
  throw error;
}

function isDuplicateEmailError(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    'code' in error && error.code === '23505' &&
    'constraint' in error && error.constraint === 'users_email_unique';
}

const registrationAccepted: RegistrationAccepted = {
  status: 'accepted',
  message: 'Registration request received. You can now try signing in.'
};

export class PostgresAuthService implements AuthService {
  private readonly schema: string;
  private readonly schemaName: string;

  constructor(private readonly pool: Pool, schemaName = 'public') {
    this.schema = quoteSchemaName(schemaName);
    this.schemaName = schemaName;
  }

  async isSetupRequired(): Promise<boolean> {
    const result = await this.pool.query<{ setup_required: boolean }>(
      `SELECT ${this.schema}.is_biasharaone_setup_required() AS setup_required`
    );
    const setupRequired = result.rows[0]?.setup_required;
    if (typeof setupRequired !== 'boolean') {
      throw new Error('PostgreSQL did not return the setup state.');
    }
    return setupRequired;
  }

  async setupOwner(input: SetupOwnerInput): Promise<RegistrationAccepted> {
    try {
      await this.createBusinessOwner(input, true);
    } catch (error) {
      if (isDuplicateEmailError(error)) {
        return registrationAccepted;
      }
      return mapRegistrationError(error);
    }
    return registrationAccepted;
  }

  async registerBusiness(input: SetupOwnerInput): Promise<RegistrationAccepted> {
    try {
      await this.createBusinessOwner(input, false);
    } catch (error) {
      if (!isDuplicateEmailError(error)) {
        return mapRegistrationError(error);
      }
    }
    return registrationAccepted;
  }

  async login(input: LoginInput, context?: LoginAttemptContext): Promise<AuthSession> {
    const email = input.email.trim().toLowerCase();
    const clientIp = normalizeClientIp(context?.clientIp);
    const challengeResult = await this.pool.query<LoginChallengeRow>(
      `SELECT ${this.schema}.get_biasharaone_login_salt($1, $2) AS login_challenge`,
      [email, clientIp]
    );
    const challengeValue = challengeResult.rows[0]?.login_challenge;
    if (
      typeof challengeValue !== 'object' ||
      challengeValue === null ||
      !('passwordSalt' in challengeValue) ||
      !('rateLimited' in challengeValue) ||
      typeof challengeValue.passwordSalt !== 'string' ||
      typeof challengeValue.rateLimited !== 'boolean'
    ) {
      throw new Error('PostgreSQL returned an invalid login challenge.');
    }
    const challenge: LoginChallenge = challengeValue as LoginChallenge;
    if (challenge.rateLimited) {
      logLoginFailure(email, clientIp);
      throw new AuthenticationError();
    }

    const saltValue = challenge.passwordSalt;
    const salt = Buffer.from(saltValue, 'base64');
    if (salt.length !== PASSWORD_SALT_BYTES || salt.toString('base64') !== saltValue) {
      throw new Error('PostgreSQL returned an invalid login challenge salt.');
    }

    const passwordKey = await derivePassword(input.password, salt);
    const token = randomBytes(32).toString('base64url');
    const result = await this.pool.query<PrincipalRow>(
      `SELECT ${this.schema}.authenticate_biasharaone_login($1, $2, $3, $4) AS principal`,
      [email, passwordKey.toString('hex'), hashToken(token), clientIp]
    );
    const principal = result.rows[0]?.principal;
    if (principal === null || principal === undefined) {
      logLoginFailure(email, clientIp);
      throw new AuthenticationError();
    }
    return { token, user: mapAuthenticatedUser(principal) };
  }

  async authenticate(token: string): Promise<AuthenticatedUser | null> {
    const result = await this.pool.query<PrincipalRow>(
      `SELECT ${this.schema}.resolve_biasharaone_session($1) AS principal`,
      [hashToken(token)]
    );
    const principal = result.rows[0]?.principal;
    return principal === null || principal === undefined ? null : mapAuthenticatedUser(principal);
  }

  async logout(token: string): Promise<void> {
    await this.pool.query(
      `SELECT ${this.schema}.revoke_biasharaone_session($1)`,
      [hashToken(token)]
    );
  }

  private async createBusinessOwner(input: SetupOwnerInput, initialSetup: boolean): Promise<AuthenticatedUser> {
    const businessId = randomUUID();
    const branchId = randomUUID();
    const userId = randomUUID();
    const passwordHash = await hashPassword(input.password);
    const result = await this.pool.query<PrincipalRow>(`
      SELECT ${this.schema}.create_biasharaone_business_owner(
        $1, $2, $3, $4, $5, $6, $7, $8, $9
      ) AS principal
    `, [
      businessId,
      input.businessName.trim(),
      userId,
      input.fullName.trim(),
      input.email.trim().toLowerCase(),
      passwordHash,
      branchId,
      null,
      initialSetup
    ]);
    const principal = result.rows[0]?.principal;
    if (principal === null || principal === undefined) {
      throw new Error(`PostgreSQL did not return the new account principal from ${this.schemaName}.`);
    }
    return mapAuthenticatedUser(principal);
  }
}
