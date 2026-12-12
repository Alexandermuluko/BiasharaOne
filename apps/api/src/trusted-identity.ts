import { isBusinessRole } from './authorization.js';
import type { AuthService, AuthenticatedUser } from './auth.js';

const verifiedIdentityBrand: unique symbol = Symbol('verified-authenticated-user');
const verifiedIdentities = new WeakSet<object>();

export type VerifiedAuthenticatedUser = AuthenticatedUser & {
  readonly [verifiedIdentityBrand]: true;
};

export async function authenticateTrustedUser(
  auth: Pick<AuthService, 'authenticate'>,
  token: string
): Promise<VerifiedAuthenticatedUser | null> {
  const user = await auth.authenticate(token);
  if (
    !user ||
    typeof user.id !== 'string' ||
    !user.id.trim() ||
    user.id !== user.id.trim() ||
    typeof user.businessId !== 'string' ||
    !user.businessId.trim() ||
    user.businessId !== user.businessId.trim() ||
    !isBusinessRole(user.role) ||
    !Array.isArray(user.branchIds) ||
    user.branchIds.some(branchId =>
      typeof branchId !== 'string' || !branchId.trim() || branchId !== branchId.trim()
    ) ||
    new Set(user.branchIds).size !== user.branchIds.length
  ) {
    return null;
  }

  const branchIds = [...user.branchIds];
  Object.freeze(branchIds);
  const principal = Object.freeze({
    ...user,
    branchIds,
    [verifiedIdentityBrand]: true as const
  });
  verifiedIdentities.add(principal);
  return principal;
}

export function isVerifiedAuthenticatedUser(value: unknown): value is VerifiedAuthenticatedUser {
  return typeof value === 'object' && value !== null && verifiedIdentities.has(value);
}
