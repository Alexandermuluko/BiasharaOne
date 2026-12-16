import { randomUUID } from 'node:crypto';
import type { Pool, QueryResultRow } from 'pg';
import { assertAuthenticatedPostgresTransactionClient, withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import type {
  CreatePartyInput,
  PartyListOptions,
  PartyListPage,
  PartyRecord,
  PartyRepository,
  SupplierProductLinkInput,
  SupplierProductRecord,
  UpdatePartyInput
} from './parties.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';

interface PartyRow extends QueryResultRow {
  id: string;
  business_id: string;
  kind: PartyRecord['kind'];
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  active: boolean;
  supplier_balance_minor?: string | null;
  customer_balance_minor?: string | null;
  credit_limit_minor?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function quoteSchemaName(schemaName: string): string {
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  return `"${schemaName}"`;
}

function toPartyRecord(row: PartyRow): PartyRecord {
  const toIso = (value: Date | string): string => {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('PostgreSQL returned an invalid party timestamp.');
    return date.toISOString();
  };
  const record: PartyRecord = {
    id: row.id,
    businessId: row.business_id,
    kind: row.kind,
    name: row.name,
    ...(row.phone === null ? {} : { phone: row.phone }),
    ...(row.email === null ? {} : { email: row.email }),
    ...(row.address === null ? {} : { address: row.address }),
    ...(row.notes === null ? {} : { notes: row.notes }),
    active: row.active,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
  if (row.kind === 'supplier') {
    const balanceMinor = Number(row.supplier_balance_minor ?? 0);
    if (!Number.isSafeInteger(balanceMinor)) {
      throw new Error('The supplier balance exceeds the supported integer minor-unit range.');
    }
    record.supplierBalanceMinor = balanceMinor;
  } else {
    const balanceMinor = Number(row.customer_balance_minor ?? 0);
    const creditLimitMinor = Number(row.credit_limit_minor ?? 0);
    if (!Number.isSafeInteger(balanceMinor) || !Number.isSafeInteger(creditLimitMinor)) {
      throw new Error('The customer account exceeds the supported integer minor-unit range.');
    }
    record.customerBalanceMinor = balanceMinor;
    record.creditLimitMinor = creditLimitMinor;
  }
  return record;
}

export class PostgresPartyRepository implements PartyRepository {
  private readonly schema: string;

  constructor(
    private readonly pool: Pool,
    private readonly user: VerifiedAuthenticatedUser,
    private readonly branchId: string,
    schemaName = 'public',
    private readonly transactionClient?: PostgresTransactionClient
  ) {
    if (!isVerifiedAuthenticatedUser(user)) {
      throw new Error('A middleware-verified identity is required for PostgreSQL party access.');
    }
    if (!user.branchIds.includes(branchId)) {
      throw new Error('The authenticated user is not assigned to the selected branch.');
    }
    this.schema = quoteSchemaName(schemaName);
    if (transactionClient) {
      assertAuthenticatedPostgresTransactionClient(transactionClient, user, branchId, schemaName);
    }
  }

  async list(businessId: string, kind?: CreatePartyInput['kind']): Promise<PartyRecord[]> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
      const result = await client.query<PartyRow>(`
        SELECT party.id, party.business_id, party.kind, party.name, party.phone, party.email,
               party.address, party.notes, party.active, party.credit_limit_minor::text,
               party.created_at, party.updated_at,
               COALESCE((
                 SELECT sum(payable.credit_minor - payable.debit_minor)::text
                 FROM ${this.schema}.supplier_payables payable
                 WHERE payable.business_id = party.business_id
                   AND payable.branch_id = $3
                   AND payable.supplier_id = party.id
               ), '0') AS supplier_balance_minor,
               COALESCE((
                 SELECT balance.balance_minor::text
                 FROM ${this.schema}.customer_account_balances balance
                 WHERE balance.business_id = party.business_id
                   AND balance.branch_id = $3
                   AND balance.customer_id = party.id
               ), '0') AS customer_balance_minor
        FROM ${this.schema}.parties party
        WHERE party.business_id = $1 AND ($2::text IS NULL OR party.kind = $2)
        ORDER BY party.created_at DESC, party.id
        LIMIT 200
      `, [businessId, kind ?? null, this.branchId]);
      return result.rows.map(toPartyRecord);
    });
  }

  async listPaged(
    businessId: string,
    kind: CreatePartyInput['kind'],
    options: PartyListOptions
  ): Promise<PartyListPage> {
    this.assertBusiness(businessId);
    const search = options.search?.trim()
      ? `${options.search.trim().replace(/[\\%_]/g, '\\$&')}%`
      : null;
    const offset = (options.page - 1) * options.pageSize;
    return this.withTransaction(async client => {
      const filters = `
        FROM ${this.schema}.parties party
        WHERE party.business_id = $1 AND party.kind = $2
          AND ($3::boolean IS NULL OR party.active = $3)
          AND ($4::text IS NULL OR lower(party.name) LIKE lower($4) ESCAPE '\\'
            OR lower(COALESCE(party.email, '')) LIKE lower($4) ESCAPE '\\'
            OR lower(COALESCE(party.phone, '')) LIKE lower($4) ESCAPE '\\')
      `;
      const count = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total ${filters}`,
        [businessId, kind, options.active ?? null, search]
      );
      const result = await client.query<PartyRow>(`
        SELECT party.id, party.business_id, party.kind, party.name, party.phone, party.email,
               party.address, party.notes, party.active, party.credit_limit_minor::text,
               party.created_at, party.updated_at,
               COALESCE((
                 SELECT sum(payable.credit_minor - payable.debit_minor)::text
                 FROM ${this.schema}.supplier_payables payable
                 WHERE payable.business_id = party.business_id
                   AND payable.branch_id = $5
                   AND payable.supplier_id = party.id
               ), '0') AS supplier_balance_minor,
               COALESCE((
                 SELECT balance.balance_minor::text
                 FROM ${this.schema}.customer_account_balances balance
                 WHERE balance.business_id = party.business_id
                   AND balance.branch_id = $5
                   AND balance.customer_id = party.id
               ), '0') AS customer_balance_minor
        ${filters}
        ORDER BY party.name, party.id
        LIMIT $6 OFFSET $7
      `, [
        businessId, kind, options.active ?? null, search, this.branchId,
        options.pageSize, offset
      ]);
      return {
        data: result.rows.map(toPartyRecord),
        page: options.page,
        pageSize: options.pageSize,
        total: Number(count.rows[0]?.total ?? 0)
      };
    });
  }

  async listSupplierProducts(
    businessId: string,
    supplierId: string
  ): Promise<SupplierProductRecord[]> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
      const result = await client.query<{
        supplier_id: string;
        product_id: string;
        product_name: string;
        product_sku: string | null;
        supplier_sku: string | null;
        active: boolean;
      }>(`
        SELECT link.supplier_id, link.product_id, product.name AS product_name,
               product.sku AS product_sku, link.supplier_sku, link.active
        FROM ${this.schema}.supplier_products link
        JOIN ${this.schema}.products product
          ON product.business_id = link.business_id AND product.id = link.product_id
        WHERE link.business_id = $1 AND link.supplier_id = $2
        ORDER BY product.name, product.id
      `, [businessId, supplierId]);
      return result.rows.map(row => ({
        supplierId: row.supplier_id,
        productId: row.product_id,
        productName: row.product_name,
        ...(row.product_sku ? { productSku: row.product_sku } : {}),
        ...(row.supplier_sku ? { supplierSku: row.supplier_sku } : {}),
        active: row.active
      }));
    });
  }

  async linkSupplierProduct(
    businessId: string,
    supplierId: string,
    productId: string,
    input: SupplierProductLinkInput,
    actorId: string
  ): Promise<SupplierProductRecord> {
    this.assertBusiness(businessId);
    if (actorId !== this.user.id) {
      throw new Error('The actor does not match the authenticated PostgreSQL identity.');
    }
    return this.withTransaction(async client => {
      const supplier = await client.query(`
        SELECT id FROM ${this.schema}.parties
        WHERE business_id = $1 AND id = $2 AND kind = 'supplier' AND active
      `, [businessId, supplierId]);
      const product = await client.query(`
        SELECT id FROM ${this.schema}.products
        WHERE business_id = $1 AND id = $2 AND active
      `, [businessId, productId]);
      if (!supplier.rows[0] || !product.rows[0]) {
        throw new Error('The supplier or product is not available in this business.');
      }
      const result = await client.query<{
        supplier_id: string;
        product_id: string;
        product_name: string;
        product_sku: string | null;
        supplier_sku: string | null;
        active: boolean;
      }>(`
        INSERT INTO ${this.schema}.supplier_products (
          business_id, supplier_id, product_id, supplier_sku, active, updated_at
        ) VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (business_id, supplier_id, product_id)
        DO UPDATE SET supplier_sku = EXCLUDED.supplier_sku,
                      active = EXCLUDED.active,
                      updated_at = now()
        RETURNING supplier_id, product_id,
          (SELECT name FROM ${this.schema}.products WHERE business_id = $1 AND id = $3) AS product_name,
          (SELECT sku FROM ${this.schema}.products WHERE business_id = $1 AND id = $3) AS product_sku,
          supplier_sku, active
      `, [businessId, supplierId, productId, input.supplierSku ?? null, input.active]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the supplier-product relationship.');
      await client.query(`
        INSERT INTO ${this.schema}.audit_logs (
          id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details
        ) VALUES ($1, $2, $3, $4, 'supplier.product_linked', 'supplier_product', $5, 'success', $6::jsonb)
      `, [
        randomUUID(), businessId, this.branchId, actorId,
        `${supplierId}:${productId}`,
        JSON.stringify({ supplierSku: input.supplierSku ?? null, active: input.active })
      ]);
      return {
        supplierId: row.supplier_id,
        productId: row.product_id,
        productName: row.product_name,
        ...(row.product_sku ? { productSku: row.product_sku } : {}),
        ...(row.supplier_sku ? { supplierSku: row.supplier_sku } : {}),
        active: row.active
      };
    });
  }

  async getById(businessId: string, id: string): Promise<PartyRecord | null> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
      const row = await this.getPartyRow(client, businessId, id);
      return row ? toPartyRecord(row) : null;
    });
  }

  async create(businessId: string, input: CreatePartyInput): Promise<PartyRecord> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
      const result = await client.query<PartyRow>(`
        INSERT INTO ${this.schema}.parties (
          id, business_id, kind, name, phone, email, address, notes, credit_limit_minor
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id, business_id, kind, name, phone, email, address, notes, active,
                  credit_limit_minor::text, created_at, updated_at
      `, [
        randomUUID(), businessId, input.kind, input.name, input.phone ?? null,
        input.email ?? null, input.address ?? null, input.notes ?? null,
        input.creditLimitMinor ?? 0
      ]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the saved party.');
      await this.writeAudit(client, input.kind, 'created', row.id);
      return toPartyRecord(row);
    });
  }

  async update(businessId: string, id: string, input: UpdatePartyInput): Promise<PartyRecord | null> {
    this.assertBusiness(businessId);
    const assignments: string[] = [];
    const values: unknown[] = [businessId, id];
    const fields: Array<[keyof UpdatePartyInput, string]> = [
      ['name', 'name'],
      ['phone', 'phone'],
      ['email', 'email'],
      ['address', 'address'],
      ['notes', 'notes'],
      ['active', 'active'],
      ['creditLimitMinor', 'credit_limit_minor']
    ];
    for (const [field, column] of fields) {
      const value = input[field];
      if (value === undefined) continue;
      values.push(value);
      assignments.push(`${column} = $${values.length}`);
    }
    if (assignments.length === 0) throw new Error('At least one party field must be provided.');
    assignments.push('updated_at = now()');
    return this.withTransaction(async client => {
      if (input.creditLimitMinor !== undefined) {
        const existing = await client.query<{ kind: PartyRecord['kind'] }>(`
          SELECT kind FROM ${this.schema}.parties
          WHERE business_id = $1 AND id = $2
          FOR UPDATE
        `, [businessId, id]);
        if (!existing.rows[0]) return null;
        if (existing.rows[0].kind !== 'customer') {
          throw new Error('Credit limits can only be set for customers.');
        }
      }
      const result = await client.query<PartyRow>(`
        UPDATE ${this.schema}.parties
        SET ${assignments.join(', ')}
        WHERE business_id = $1 AND id = $2
        RETURNING id, business_id, kind, name, phone, email, address, notes, active,
                  credit_limit_minor::text, created_at, updated_at
      `, values);
      const row = result.rows[0];
      if (!row) return null;
      const updated = await this.getPartyRow(client, businessId, id);
      if (!updated) throw new Error('The updated party could not be read.');
      await this.writeAudit(client, updated.kind, 'updated', updated.id);
      return toPartyRecord(updated);
    });
  }

  private withTransaction<T>(operation: (client: PostgresTransactionClient) => Promise<T>): Promise<T> {
    if (this.transactionClient) return operation(this.transactionClient);
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool, this.user, this.branchId, operation, { schemaName: this.schema.slice(1, -1) }
    );
  }

  private assertBusiness(businessId: string): void {
    if (businessId !== this.user.businessId) {
      throw new Error('The requested business does not match the authenticated PostgreSQL identity.');
    }
  }

  private async getPartyRow(
    client: PostgresTransactionClient,
    businessId: string,
    id: string
  ): Promise<PartyRow | null> {
    const result = await client.query<PartyRow>(`
      SELECT party.id, party.business_id, party.kind, party.name, party.phone, party.email,
             party.address, party.notes, party.active, party.credit_limit_minor::text,
             party.created_at, party.updated_at,
             COALESCE((
               SELECT sum(payable.credit_minor - payable.debit_minor)::text
               FROM ${this.schema}.supplier_payables payable
               WHERE payable.business_id = party.business_id
                 AND payable.branch_id = $3
                 AND payable.supplier_id = party.id
             ), '0') AS supplier_balance_minor,
             COALESCE((
               SELECT balance.balance_minor::text
               FROM ${this.schema}.customer_account_balances balance
               WHERE balance.business_id = party.business_id
                 AND balance.branch_id = $3
                 AND balance.customer_id = party.id
             ), '0') AS customer_balance_minor
      FROM ${this.schema}.parties party
      WHERE party.business_id = $1 AND party.id = $2
    `, [businessId, id, this.branchId]);
    return result.rows[0] ?? null;
  }

  private async writeAudit(
    client: PostgresTransactionClient,
    kind: PartyRecord['kind'],
    action: 'created' | 'updated',
    id: string
  ): Promise<void> {
    await client.query(`
      INSERT INTO ${this.schema}.audit_logs (
        id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details
      ) VALUES ($1, $2, $3, $4, $5, 'party', $6, 'success', jsonb_build_object('kind', $7::text))
    `, [
      randomUUID(), this.user.businessId, this.branchId, this.user.id,
      `${kind}.${action}`, id, kind
    ]);
  }
}
