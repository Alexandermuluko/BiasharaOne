export const businessRoles = [
  'owner',
  'branch_manager',
  'cashier',
  'inventory_officer',
  'accountant',
  'auditor',
  'member'
] as const;

export type BusinessRole = (typeof businessRoles)[number];

export const businessPermissions = [
  'catalogue:read',
  'catalogue:write',
  'inventory:read',
  'inventory:adjust',
  'inventory:approve',
  'inventory:receive',
  'inventory:transfer',
  'purchasing:read',
  'purchasing:write',
  'purchasing:approve',
  'purchasing:return',
  'sales:read',
  'sales:create',
  'sales:cancel_any',
  'sales:refund',
  'registers:read',
  'registers:manage',
  'tax:read',
  'tax:configure',
  'customers:read',
  'customers:write',
  'suppliers:read',
  'suppliers:write',
  'members:invite'
] as const;

export type BusinessPermission = (typeof businessPermissions)[number];

const allPermissions: readonly BusinessPermission[] = businessPermissions;

const permissionsByRole = new Map<BusinessRole, ReadonlySet<BusinessPermission>>([
  ['owner', new Set(allPermissions)],
  ['branch_manager', new Set(allPermissions)],
  ['cashier', new Set(['catalogue:read', 'inventory:read', 'sales:read', 'sales:create', 'registers:read', 'registers:manage', 'tax:read', 'customers:read', 'customers:write'])],
  ['inventory_officer', new Set(['catalogue:read', 'catalogue:write', 'inventory:read', 'inventory:receive', 'purchasing:read', 'suppliers:read', 'suppliers:write'])],
  ['accountant', new Set(['catalogue:read', 'inventory:read', 'purchasing:read', 'sales:read', 'registers:read', 'tax:read', 'customers:read', 'suppliers:read'])],
  ['auditor', new Set(['catalogue:read', 'inventory:read', 'purchasing:read', 'sales:read', 'registers:read', 'tax:read', 'customers:read', 'suppliers:read'])],
  ['member', new Set()]
]);

export function hasLegacyBusinessPermission(role: BusinessRole, permission: BusinessPermission): boolean {
  return permissionsByRole.get(role)?.has(permission) ?? false;
}

const customPermissionAliases: Readonly<Record<string, readonly BusinessPermission[]>> = {
  'business:admin': [],
  'users:manage': ['members:invite'],
  'roles:manage': [],
  'branches:manage': [],
  'catalogue:manage': ['catalogue:read', 'catalogue:write'],
  'inventory:manage': ['inventory:read', 'inventory:adjust', 'inventory:approve', 'inventory:receive', 'inventory:transfer'],
  'purchasing:manage': ['purchasing:read', 'purchasing:write', 'purchasing:approve', 'purchasing:return', 'suppliers:read', 'suppliers:write'],
  'pos:manage': ['sales:read', 'sales:create', 'sales:cancel_any', 'sales:refund', 'registers:read', 'registers:manage'],
  'financial:read': ['sales:read', 'registers:read'],
  'customer:manage': ['customers:read', 'customers:write']
};

export function customRoleHasBusinessPermission(
  permissionKeys: readonly string[],
  permission: BusinessPermission
): boolean {
  return permissionKeys.some(key =>
    key === permission || customPermissionAliases[key]?.includes(permission) === true
  );
}

export function hasBusinessPermission(role: BusinessRole, permission: BusinessPermission): boolean {
  return hasLegacyBusinessPermission(role, permission);
}

export function isBusinessRole(role: unknown): role is BusinessRole {
  return typeof role === 'string' && businessRoles.some(candidate => candidate === role);
}
