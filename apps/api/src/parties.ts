import { z } from 'zod';

export const partyKinds = ['customer', 'supplier'] as const;

export const createPartySchema = z.object({
  kind: z.enum(partyKinds),
  name: z.string().trim().min(2).max(160),
  phone: z.string().trim().max(32).optional(),
  email: z.string().trim().email().max(254).optional(),
  address: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(500).optional(),
  creditLimitMinor: z.number().int().min(0).max(2_000_000_000).optional()
}).strict().superRefine((input, context) => {
  if (input.kind === 'supplier' && input.creditLimitMinor !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['creditLimitMinor'],
      message: 'Credit limits can only be set for customers.'
    });
  }
});

export const updatePartySchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  phone: z.string().trim().max(32).optional(),
  email: z.union([z.literal(''), z.string().trim().email().max(254)]).optional(),
  address: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(500).optional(),
  active: z.boolean().optional(),
  creditLimitMinor: z.number().int().min(0).max(2_000_000_000).optional()
}).strict().refine(input => Object.keys(input).length > 0, 'At least one party field must be provided.');

export const supplierProductLinkSchema = z.object({
  supplierSku: z.string().trim().max(80).optional(),
  active: z.boolean().default(true)
}).strict();

export type CreatePartyInput = z.infer<typeof createPartySchema>;
export type UpdatePartyInput = z.infer<typeof updatePartySchema>;
export type SupplierProductLinkInput = z.infer<typeof supplierProductLinkSchema>;

export interface PartyListOptions {
  page: number;
  pageSize: number;
  search?: string;
  active?: boolean;
}

export interface PartyListPage {
  data: PartyRecord[];
  page: number;
  pageSize: number;
  total: number;
}

export interface SupplierProductRecord {
  supplierId: string;
  productId: string;
  productName: string;
  productSku?: string;
  supplierSku?: string;
  active: boolean;
}

export interface PartyRecord extends CreatePartyInput {
  id: string;
  businessId: string;
  active: boolean;
  supplierBalanceMinor?: number;
  customerBalanceMinor?: number;
  creditLimitMinor?: number;
  createdAt: string;
  updatedAt: string;
}

export interface PartyRepository {
  list(businessId: string, kind?: CreatePartyInput['kind']): Promise<PartyRecord[]>;
  listPaged?(
    businessId: string,
    kind: CreatePartyInput['kind'],
    options: PartyListOptions
  ): Promise<PartyListPage>;
  listSupplierProducts?(businessId: string, supplierId: string): Promise<SupplierProductRecord[]>;
  linkSupplierProduct?(
    businessId: string,
    supplierId: string,
    productId: string,
    input: SupplierProductLinkInput,
    actorId: string
  ): Promise<SupplierProductRecord>;
  getById(businessId: string, id: string): Promise<PartyRecord | null>;
  create(businessId: string, input: CreatePartyInput): Promise<PartyRecord>;
  update(businessId: string, id: string, input: UpdatePartyInput): Promise<PartyRecord | null>;
}

export class PartyNotFoundError extends Error {
  constructor() {
    super('The selected customer or supplier was not found in this business.');
    this.name = 'PartyNotFoundError';
  }
}
