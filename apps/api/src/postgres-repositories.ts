import type { Pool } from 'pg';
import type { AdministrationRepository } from './administration.js';
import type { InventoryControlsRepository, InventoryRepository } from './inventory.js';
import type { PartyRepository } from './parties.js';
import type { ProductRepository } from './products.js';
import { withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import type { SalesRepository } from './sales.js';
import { PostgresInventoryRepository } from './postgres-inventory-repository.js';
import { PostgresPartyRepository } from './postgres-party-repository.js';
import { PostgresProductRepository } from './postgres-product-repository.js';
import { PostgresSalesRepository } from './postgres-sales-repository.js';
import { PostgresAdministrationRepository } from './postgres-administration-repository.js';
import type { VerifiedAuthenticatedUser } from './trusted-identity.js';
import type { CustomRoleRepository } from './custom-roles.js';
import { PostgresCustomRoleRepository } from './postgres-custom-role-repository.js';
import { PostgresAuthorizationService } from './postgres-authorization-service.js';

export interface PostgresBusinessRepositories {
  administration: AdministrationRepository;
  customRoles: CustomRoleRepository;
  authorization: PostgresAuthorizationService;
  products: ProductRepository;
  parties: PartyRepository;
  inventory: InventoryRepository;
  inventoryControls: InventoryControlsRepository;
  sales: SalesRepository;
}

export type PostgresRequestRepositoryFactory = (
  user: VerifiedAuthenticatedUser,
  branchId: string
) => PostgresBusinessRepositories;

function createRepositories(
  pool: Pool,
  user: VerifiedAuthenticatedUser,
  branchId: string,
  schemaName: string,
  transactionClient?: PostgresTransactionClient
): PostgresBusinessRepositories {
  const inventory = new PostgresInventoryRepository(pool, user, branchId, schemaName, transactionClient);
  return {
    administration: new PostgresAdministrationRepository(pool, user, branchId, schemaName, transactionClient),
    customRoles: new PostgresCustomRoleRepository(pool, user, branchId, schemaName),
    authorization: new PostgresAuthorizationService(pool, schemaName),
    products: new PostgresProductRepository(pool, user, branchId, schemaName, transactionClient),
    parties: new PostgresPartyRepository(pool, user, branchId, schemaName, transactionClient),
    inventory,
    inventoryControls: inventory,
    sales: new PostgresSalesRepository(pool, user, branchId, schemaName, transactionClient)
  };
}

export function createPostgresRequestRepositoryFactory(
  pool: Pool,
  schemaName = 'public'
): PostgresRequestRepositoryFactory {
  return (user, branchId) => createRepositories(pool, user, branchId, schemaName);
}

export function withPostgresRepositoryUnitOfWork<T>(
  pool: Pool,
  user: VerifiedAuthenticatedUser,
  branchId: string,
  operation: (repositories: PostgresBusinessRepositories) => Promise<T>,
  schemaName = 'public'
): Promise<T> {
  return withAuthenticatedPostgresBusinessTransaction(
    pool,
    user,
    branchId,
    client => operation(createRepositories(pool, user, branchId, schemaName, client)),
    { schemaName }
  );
}
