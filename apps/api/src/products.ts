import { z } from 'zod';

export const createProductSchema = z.object({
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().max(80).optional(),
  categoryName: z.string().trim().min(1).max(100).optional(),
  priceMinor: z.number().int().nonnegative().max(2_000_000_000),
  currency: z.string().trim().length(3).default('KES'),
  quantityPrecision: z.number().int().min(0).max(3).optional(),
  unitOfMeasure: z.string().trim().min(1).max(24).optional()
}).strict();

export const updateProductSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  sku: z.string().trim().max(80).nullable().optional(),
  categoryName: z.string().trim().min(1).max(100).nullable().optional(),
  priceMinor: z.number().int().nonnegative().max(2_000_000_000).optional(),
  currency: z.string().trim().length(3).optional(),
  quantityPrecision: z.number().int().min(0).max(3).optional(),
  active: z.boolean().optional()
}).strict().refine(input => Object.keys(input).length > 0, 'At least one product field must be provided.');

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export const productImageSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  dataBase64: z.string().min(1).max(2_000_000)
}).strict();

export type ProductImageInput = z.infer<typeof productImageSchema>;

export interface ProductImageRecord extends ProductImageInput {
  businessId: string;
  productId: string;
  updatedAt: string;
}

export class ResourceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResourceConflictError';
  }
}

export interface ProductRecord extends Omit<CreateProductInput, 'unitOfMeasure'> {
  id: string;
  businessId: string;
  unitOfMeasure?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductRepository {
  list(businessId: string): Promise<ProductRecord[]>;
  getById(businessId: string, productId: string): Promise<ProductRecord | null>;
  create(businessId: string, input: CreateProductInput): Promise<ProductRecord>;
  update(businessId: string, productId: string, input: UpdateProductInput): Promise<ProductRecord | null>;
  getImage(businessId: string, productId: string): Promise<ProductImageRecord | null>;
  setImage(businessId: string, productId: string, input: ProductImageInput): Promise<ProductImageRecord | null>;
  removeImage(businessId: string, productId: string): Promise<boolean>;
}
