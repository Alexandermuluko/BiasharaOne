import { randomUUID } from 'node:crypto';
import type { Pool, QueryResultRow } from 'pg';
import { assertAuthenticatedPostgresTransactionClient, withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import { ResourceConflictError, type CreateProductInput, type ProductImageInput, type ProductImageRecord, type ProductRecord, type ProductRepository, type UpdateProductInput } from './products.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';

interface ProductRow extends QueryResultRow {
  id: string;
  business_id: string;
  name: string;
  sku: string | null;
  category_name: string | null;
  price_minor: string;
  currency: string;
  quantity_precision: number;
  unit_of_measure: string;
  active: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ProductImageRow extends QueryResultRow {
  business_id: string;
  product_id: string;
  content_type: ProductImageInput['contentType'];
  data_base64: string;
  updated_at: Date | string;
}

function quoteSchemaName(schemaName: string): string {
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  return `"${schemaName}"`;
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('PostgreSQL returned an invalid product timestamp.');
  return date.toISOString();
}

function toProductRecord(row: ProductRow): ProductRecord {
  const priceMinor = Number(row.price_minor);
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
    throw new Error('PostgreSQL returned a product price outside the supported integer range.');
  }
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    ...(row.sku === null ? {} : { sku: row.sku }),
    ...(row.category_name === null ? {} : { categoryName: row.category_name }),
    priceMinor,
    currency: row.currency,
    quantityPrecision: row.quantity_precision,
    unitOfMeasure: row.unit_of_measure,
    active: row.active,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at)
  };
}

function toProductImageRecord(row: ProductImageRow): ProductImageRecord {
  return {
    businessId: row.business_id,
    productId: row.product_id,
    contentType: row.content_type,
    dataBase64: row.data_base64,
    updatedAt: toIsoString(row.updated_at)
  };
}

function isDuplicateSku(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    'code' in error && error.code === '23505' &&
    'constraint' in error && error.constraint === 'products_business_sku_unique';
}

export class PostgresProductRepository implements ProductRepository {
  private readonly schema: string;

  constructor(
    private readonly pool: Pool,
    private readonly user: VerifiedAuthenticatedUser,
    private readonly branchId: string,
    schemaName = 'public',
    private readonly transactionClient?: PostgresTransactionClient
  ) {
    if (!isVerifiedAuthenticatedUser(user)) {
      throw new Error('A middleware-verified identity is required for PostgreSQL product access.');
    }
    if (!user.branchIds.includes(branchId)) {
      throw new Error('The authenticated user is not assigned to the selected branch.');
    }
    this.schema = quoteSchemaName(schemaName);
    if (transactionClient) {
      assertAuthenticatedPostgresTransactionClient(transactionClient, user, branchId, schemaName);
    }
  }

  async list(businessId: string): Promise<ProductRecord[]> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
        const result = await client.query<ProductRow>(`
          SELECT id, business_id, name, sku, category_name, price_minor, currency, quantity_precision, unit_of_measure, active, created_at, updated_at
          FROM ${this.schema}.products
          WHERE business_id = $1
          ORDER BY created_at DESC
          LIMIT 200
        `, [this.user.businessId]);
        return result.rows.map(toProductRecord);
    });
  }

  async getById(businessId: string, productId: string): Promise<ProductRecord | null> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
        const result = await client.query<ProductRow>(`
          SELECT id, business_id, name, sku, category_name, price_minor, currency, quantity_precision, unit_of_measure, active, created_at, updated_at
          FROM ${this.schema}.products
          WHERE business_id = $1 AND id = $2
        `, [this.user.businessId, productId]);
        return result.rows[0] ? toProductRecord(result.rows[0]) : null;
    });
  }

  async create(businessId: string, input: CreateProductInput): Promise<ProductRecord> {
    this.assertBusiness(businessId);
    try {
      return await this.withTransaction(async client => {
          const result = await client.query<ProductRow>(`
            INSERT INTO ${this.schema}.products (id, business_id, name, sku, category_name, price_minor, currency, quantity_precision, unit_of_measure)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id, business_id, name, sku, category_name, price_minor, currency, quantity_precision, unit_of_measure, active, created_at, updated_at
          `, [
            randomUUID(), this.user.businessId, input.name, input.sku ?? null, input.categoryName ?? null,
            input.priceMinor, input.currency, input.quantityPrecision ?? 0, input.unitOfMeasure ?? 'each'
          ]);
          const product = result.rows[0];
          if (!product) throw new Error('PostgreSQL did not return the created product.');
          return toProductRecord(product);
      });
    } catch (error) {
      if (isDuplicateSku(error)) throw new ResourceConflictError('A product with this SKU already exists.');
      throw error;
    }
  }

  async update(businessId: string, productId: string, input: UpdateProductInput): Promise<ProductRecord | null> {
    this.assertBusiness(businessId);
    try {
      return await this.withTransaction(async client => {
          if (input.quantityPrecision !== undefined) {
            const current = await client.query<{ quantity_precision: number }>(`
              SELECT quantity_precision
              FROM ${this.schema}.products
              WHERE business_id = $1 AND id = $2
              FOR UPDATE
            `, [this.user.businessId, productId]);
            const existing = current.rows[0];
            if (existing && input.quantityPrecision < existing.quantity_precision) {
              throw new ResourceConflictError('Quantity precision cannot be reduced after product creation.');
            }
          }
          const assignments = ['updated_at = now()'];
          const values: unknown[] = [this.user.businessId, productId];
          const add = (column: string, value: unknown) => {
            values.push(value);
            assignments.push(`${column} = $${values.length}`);
          };
          if (input.name !== undefined) add('name', input.name);
          if (input.sku !== undefined) add('sku', input.sku);
          if (input.categoryName !== undefined) add('category_name', input.categoryName);
          if (input.priceMinor !== undefined) add('price_minor', input.priceMinor);
          if (input.currency !== undefined) add('currency', input.currency);
          if (input.quantityPrecision !== undefined) add('quantity_precision', input.quantityPrecision);
          if (input.active !== undefined) add('active', input.active);
          const result = await client.query<ProductRow>(`
            UPDATE ${this.schema}.products
            SET ${assignments.join(', ')}
            WHERE business_id = $1 AND id = $2
            RETURNING id, business_id, name, sku, category_name, price_minor, currency, quantity_precision, unit_of_measure, active, created_at, updated_at
          `, values);
          return result.rows[0] ? toProductRecord(result.rows[0]) : null;
      });
    } catch (error) {
      if (isDuplicateSku(error)) throw new ResourceConflictError('A product with this SKU already exists.');
      throw error;
    }
  }

  async getImage(businessId: string, productId: string): Promise<ProductImageRecord | null> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
        const result = await client.query<ProductImageRow>(`
          SELECT business_id, product_id, content_type, data_base64, updated_at
          FROM ${this.schema}.product_images
          WHERE business_id = $1 AND product_id = $2
        `, [this.user.businessId, productId]);
        return result.rows[0] ? toProductImageRecord(result.rows[0]) : null;
    });
  }

  async setImage(
    businessId: string,
    productId: string,
    input: ProductImageInput
  ): Promise<ProductImageRecord | null> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
        const product = await client.query(`
          SELECT 1 FROM ${this.schema}.products
          WHERE business_id = $1 AND id = $2
        `, [this.user.businessId, productId]);
        if (product.rowCount !== 1) return null;

        const result = await client.query<ProductImageRow>(`
          INSERT INTO ${this.schema}.product_images (business_id, product_id, content_type, data_base64, updated_at)
          VALUES ($1, $2, $3, $4, now())
          ON CONFLICT (business_id, product_id)
          DO UPDATE SET content_type = EXCLUDED.content_type,
                        data_base64 = EXCLUDED.data_base64,
                        updated_at = EXCLUDED.updated_at
          RETURNING business_id, product_id, content_type, data_base64, updated_at
        `, [this.user.businessId, productId, input.contentType, input.dataBase64]);
        const image = result.rows[0];
        if (!image) throw new Error('PostgreSQL did not return the saved product image.');
        return toProductImageRecord(image);
    });
  }

  async removeImage(businessId: string, productId: string): Promise<boolean> {
    this.assertBusiness(businessId);
    return this.withTransaction(async client => {
        const result = await client.query(`
          DELETE FROM ${this.schema}.product_images
          WHERE business_id = $1 AND product_id = $2
        `, [this.user.businessId, productId]);
        return result.rowCount === 1;
    });
  }

  private withTransaction<T>(operation: (client: PostgresTransactionClient) => Promise<T>): Promise<T> {
    if (this.transactionClient) return operation(this.transactionClient);
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool,
      this.user,
      this.branchId,
      operation,
      { schemaName: this.schema.slice(1, -1) }
    );
  }

  private assertBusiness(businessId: string): void {
    if (businessId !== this.user.businessId) {
      throw new Error('The requested business does not match the authenticated PostgreSQL identity.');
    }
  }
}
