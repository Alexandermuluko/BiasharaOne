import express, { type ErrorRequestHandler, type Request, type Response, type RequestHandler } from 'express';
import cors from 'cors';
import { randomUUID } from 'node:crypto';
import { ZodError, z } from 'zod';
import { AuthenticationError, AuthenticationRequiredError, AuthorizationError, BranchAccessError, loginSchema, setupOwnerSchema, type AuthenticatedUser, type AuthService } from './auth.js';
import { hasLegacyBusinessPermission, type BusinessPermission } from './authorization.js';
import { AdministrationInputError, AdministrationNotFoundError, createBranchSchema, createMemberSchema, updateBranchSchema, updateMemberSchema, type AdministrationRepository } from './administration.js';
import { authenticateTrustedUser, isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';
import type { PostgresBusinessRepositories, PostgresRequestRepositoryFactory } from './postgres-repositories.js';
import { assignCustomRoleSchema, createCustomRoleSchema, CustomRoleAssignmentInputError, CustomRoleAssignmentNotFoundError, updateCustomRoleSchema, type CustomRoleRepository } from './custom-roles.js';
import { createProductSchema, productImageSchema, ResourceConflictError, updateProductSchema, type ProductRepository } from './products.js';
import { createPartySchema, PartyNotFoundError, partyKinds, supplierProductLinkSchema, updatePartySchema, type PartyRepository } from './parties.js';
import { adjustInventorySchema, approvePurchaseOrderOverReceiptSchema, createPurchaseOrderSchema, createStockTransferSchema, createSupplierReturnSchema, DuplicateReceivingDocumentError, IdempotencyConflictError, InsufficientStockError, inventoryCountLineSchema, InventoryCountApprovalError, InventoryCountNotFoundError, InventoryCountStateError, InventoryProductNotFoundError, InventoryQuantityPrecisionError, InventoryReconciliationError, InventoryUnitConversionError, lowStockThresholdSchema, productUnitConversionSchema, PostgresInventoryWorkflowUnavailableError, PurchaseOrderAmountError, PurchaseOrderLineMismatchError, PurchaseOrderNotFoundError, PurchaseOrderQuantityExceededError, PurchaseOrderStateError, PurchaseOrderSupplierMismatchError, receiveGoodsSchema, receiveStockTransferSchema, ReceivingAmountError, startInventoryCountSchema, supplierPayableSettlementReverseSchema, supplierPayableSettlementSchema, supplierReturnSettlementReverseSchema, supplierReturnSettlementSchema, transferActionSchema, SupplierNotFoundError, StockTransferBranchMismatchError, StockTransferInsufficientStockError, StockTransferLineMismatchError, StockTransferNotFoundError, StockTransferQuantityExceededError, StockTransferStateError, SupplierReturnAmountError, SupplierReturnInsufficientStockError, SupplierReturnLineMismatchError, SupplierReturnNotFoundError, SupplierReturnQuantityExceededError, SupplierReturnReceivingNotFoundError, updatePurchaseOrderSchema, type InventoryControlsRepository, type InventoryRepository } from './inventory.js';
import { checkoutSaleSchema, closeShiftSchema, customerRepaymentSchema, HeldSaleConflictError, HeldSaleIdempotencyConflictError, HeldSaleNotFoundError, HeldSaleOwnershipError, holdSaleSchema, InsufficientTenderError, openShiftSchema, paymentCallbackSchema, paymentReversalSchema, refundSaleSchema, RegisterAlreadyOpenError, RegisterShiftClosedError, RegisterShiftRequiredError, SaleAmountError, SaleCreditLimitExceededError, SaleCustomerNotFoundError, SaleIdempotencyConflictError, SaleInsufficientStockError, SaleProductNotFoundError, SaleRefundIdempotencyConflictError, SaleRefundInsufficientCashError, SaleRefundLineMismatchError, SaleRefundNotFoundError, SaleRefundQuantityExceededError, SaleRefundRegisterRequiredError, taxClassSchema, taxPolicySchema, WorkspaceDraftConflictError, type SalesRepository } from './sales.js';
import { acceptInvitationSchema, createInvitationSchema, IdentityInvitationConflictError, IdentityInvitationError, IdentityWorkflowAuthorizationError, IdentityWorkflowRateLimitError, passwordRecoveryConfirmSchema, passwordRecoveryRequestSchema, PasswordRecoveryError, type IdentityWorkflowService } from './identity-workflows.js';
import { EmailDeliveryError } from './email-delivery.js';

export interface AppDependencies {
  auth: AuthService;
  identityWorkflows?: IdentityWorkflowService;
  products?: ProductRepository;
  parties?: PartyRepository;
  inventory?: InventoryRepository;
  inventoryControls?: InventoryControlsRepository;
  administration?: AdministrationRepository;
  customRoles?: CustomRoleRepository;
  sales?: SalesRepository;
  databaseStatus: () => 'connected' | 'disconnected';
  corsOrigins?: string[];
  postgresRepositoriesForRequest?: PostgresRequestRepositoryFactory;
}

type RequestRepositories = {
  products: ProductRepository;
  parties: PartyRepository;
  inventory: InventoryRepository;
  inventoryControls?: InventoryControlsRepository;
  administration?: AdministrationRepository;
  customRoles?: CustomRoleRepository;
  sales: SalesRepository;
};

const salesAnalyticsQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  granularity: z.enum(['day', 'week', 'month', 'year']).default('day'),
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().min(1).max(100).optional()
}).strict().superRefine((query, context) => {
  const from = Date.parse(query.from);
  const to = Date.parse(query.to);
  if (to <= from) {
    context.addIssue({ code: 'custom', message: 'The report end date must be after its start date.', path: ['to'] });
  } else if (to - from > 6 * 366 * 24 * 60 * 60 * 1000) {
    context.addIssue({ code: 'custom', message: 'Analytics date ranges cannot exceed six years.', path: ['to'] });
  }
});
const workspaceDraftKeySchema = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,119}$/);
const workspaceDraftSaveSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
}).strict();
const workspaceDraftDeleteSchema = z.object({
  expectedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
}).strict();

function getRequestRepositories(deps: AppDependencies, res: Response): RequestRepositories {
  const scoped = res.locals.repositories as PostgresBusinessRepositories | undefined;
  if (scoped) return scoped;
  if (!deps.products || !deps.parties || !deps.inventory || !deps.sales) {
    throw new PostgresInventoryWorkflowUnavailableError();
  }
  return {
    products: deps.products,
    parties: deps.parties,
    inventory: deps.inventory,
    sales: deps.sales,
    ...(deps.inventoryControls ? { inventoryControls: deps.inventoryControls } : {}),
    ...(deps.administration ? { administration: deps.administration } : {}),
    ...(deps.customRoles ? { customRoles: deps.customRoles } : {})
  };
}

async function hasRequestPermission(
  deps: AppDependencies,
  res: Response,
  user: VerifiedAuthenticatedUser,
  branchId: string,
  permission: BusinessPermission
): Promise<boolean> {
  const scoped = res.locals.repositories as PostgresBusinessRepositories | undefined;
  if (scoped?.authorization) {
    return scoped.authorization.hasPermission(user, branchId, permission);
  }
  if (deps.postgresRepositoriesForRequest) return false;
  return hasLegacyBusinessPermission(user.role, permission);
}

export function createRequireAuthentication(
  auth: Pick<AuthService, 'authenticate'>,
  repositoriesForRequest?: PostgresRequestRepositoryFactory
): RequestHandler {
  return (req, res, next) => {
    const authorization = req.get('authorization');
    const token = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (!token) {
      next(new AuthenticationRequiredError());
      return;
    }

    void authenticateTrustedUser(auth, token).then(user => {
      if (!user) next(new AuthenticationRequiredError());
      else {
        res.locals.user = user;
        if (repositoriesForRequest) {
          const { branchId } = getAuthenticatedRequestContext(req, res);
          res.locals.repositories = repositoriesForRequest(user, branchId);
        }
        next();
      }
    }).catch(next);
  };
}

export function getVerifiedAuthenticatedUser(res: Response): VerifiedAuthenticatedUser {
  const user: unknown = res.locals.user;
  if (!isVerifiedAuthenticatedUser(user)) throw new AuthenticationRequiredError();
  return user;
}

export function getAuthenticatedRequestContext(
  req: Request,
  res: Response
): { user: VerifiedAuthenticatedUser; branchId: string } {
  const user = getVerifiedAuthenticatedUser(res);
  const branchId = req.get('x-branch-id') ?? user.branchIds[0];
  if (!branchId || !user.branchIds.includes(branchId)) throw new BranchAccessError();
  res.locals.branchId = branchId;
  res.setHeader('X-BiasharaOne-Branch-Id', branchId);
  return { user, branchId };
}

export function createApp(deps: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: deps.corsOrigins ?? ['http://localhost:5173'] }));
  app.use(express.json({ limit: '3mb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const requireAuthentication = createRequireAuthentication(deps.auth, deps.postgresRepositoriesForRequest);

  const getAuthenticatedUser = (req: express.Request, res: express.Response): VerifiedAuthenticatedUser => {
    return getAuthenticatedRequestContext(req, res).user;
  };
  const getInventoryControls = (res: Response): InventoryControlsRepository => {
    const repository = getRequestRepositories(deps, res).inventoryControls;
    if (!repository) throw new PostgresInventoryWorkflowUnavailableError();
    return repository;
  };

  const requirePermission = (permission: BusinessPermission): express.RequestHandler => (req, res, next) => {
    void (async () => {
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      if (!await hasRequestPermission(deps, res, user, branchId, permission)) {
        throw new AuthorizationError();
      }
    })().then(() => next(), next);
  };
  const requireBusinessOwner: express.RequestHandler = (req, res, next) => {
    void (async () => {
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      const scoped = res.locals.repositories as PostgresBusinessRepositories | undefined;
      const isOwner = scoped?.authorization
        ? await scoped.authorization.isBusinessOwner(user, branchId)
        : !deps.postgresRepositoriesForRequest && user.role === 'owner';
      if (!isOwner) throw new AuthorizationError();
    })().then(() => next(), next);
  };
  const getAdministrationRepository = (res: Response): AdministrationRepository | undefined =>
    getRequestRepositories(deps, res).administration;

  app.get('/health', (_req, res) => {
    const database = deps.databaseStatus();
    res.status(database === 'connected' ? 200 : 503).json({
      status: database === 'connected' ? 'ok' : 'degraded',
      service: 'biasharaone-business-api',
      database,
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/v1/setup', async (_req, res, next) => {
    try {
      res.json({ setupRequired: await deps.auth.isSetupRequired() });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/setup', async (req, res, next) => {
    try {
      const input = setupOwnerSchema.parse(req.body);
      const setup = await deps.auth.setupOwner(input);
      if (!('user' in setup)) {
        res.status(202).json(setup);
        return;
      }
      res.status(201).json(setup);
    } catch (error) { next(error); }
  });

  app.post('/api/v1/auth/login', async (req, res, next) => {
    try {
      const input = loginSchema.parse(req.body);
      const clientIp = req.socket.remoteAddress;
      res.json(await deps.auth.login(input, clientIp ? { clientIp } : undefined));
    } catch (error) { next(error); }
  });

  app.post('/api/v1/auth/register', async (req, res, next) => {
    try {
      const input = setupOwnerSchema.parse(req.body);
      const registration = await deps.auth.registerBusiness(input);
      if (!('user' in registration)) {
        res.status(202).json(registration);
        return;
      }
      res.status(201).json(registration);
    } catch (error) { next(error); }
  });

  app.get('/api/v1/auth/me', requireAuthentication, async (req, res, next) => {
    try {
      res.json({ data: getVerifiedAuthenticatedUser(res) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/auth/logout', requireAuthentication, async (req, res, next) => {
    try {
      const token = req.get('authorization')?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
      if (!token) throw new AuthenticationRequiredError();
      await deps.auth.logout(token);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  const identityWorkflowsUnavailable = (res: Response) => {
    res.status(501).json({
      error: { code: 'IDENTITY_WORKFLOWS_UNAVAILABLE', message: 'Identity workflows are unavailable in this runtime.' }
    });
  };

  app.get('/api/v1/invitations/roles', requireAuthentication, requirePermission('members:invite'), async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      res.json({ data: await deps.identityWorkflows.listAssignableRoles(user, branchId) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/invitations/branches', requireAuthentication, requirePermission('members:invite'), async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      res.json({ data: await deps.identityWorkflows.listAssignableBranches(user, branchId) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/invitations', requireAuthentication, requirePermission('members:invite'), async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      res.json({ data: await deps.identityWorkflows.listInvitations(user, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/invitations', requireAuthentication, requirePermission('members:invite'), async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const input = createInvitationSchema.parse(req.body);
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      res.status(201).json({ data: await deps.identityWorkflows.createInvitation(user, branchId, input) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/invitations/accept', async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const input = acceptInvitationSchema.parse(req.body);
      const authorization = req.get('authorization');
      const bearerToken = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
      if (authorization && !bearerToken) throw new AuthenticationRequiredError();
      const existingUser = bearerToken ? await authenticateTrustedUser(deps.auth, bearerToken) : null;
      if (bearerToken && !existingUser) throw new AuthenticationRequiredError();
      const result = await deps.identityWorkflows.acceptInvitation(
        input.token,
        existingUser ?? undefined,
        input.password
      );
      res.status(result.token ? 201 : 200).json({ data: result });
    } catch (error) { next(error); }
  });

  app.delete('/api/v1/invitations/:invitationId', requireAuthentication, requirePermission('members:invite'), async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const invitationId = z.string().trim().min(1).max(64).parse(req.params.invitationId);
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      await deps.identityWorkflows.revokeInvitation(user, branchId, invitationId);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.post('/api/v1/invitations/:invitationId/resend', requireAuthentication, requirePermission('members:invite'), async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const invitationId = z.string().trim().min(1).max(64).parse(req.params.invitationId);
      const { user, branchId } = getAuthenticatedRequestContext(req, res);
      res.json({ data: await deps.identityWorkflows.resendInvitation(user, branchId, invitationId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/auth/password-recovery/request', async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const input = passwordRecoveryRequestSchema.parse(req.body);
      await deps.identityWorkflows.requestPasswordRecovery(input.email, req.socket.remoteAddress);
      res.status(202).json({
        message: 'If an account matches that email address, recovery instructions will be sent.'
      });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/auth/password-recovery/confirm', async (req, res, next) => {
    try {
      if (!deps.identityWorkflows) return identityWorkflowsUnavailable(res);
      const input = passwordRecoveryConfirmSchema.parse(req.body);
      const notificationStatus = await deps.identityWorkflows.confirmPasswordRecovery(input.token, input.password);
      res.json({
        message: 'Your password has been reset. Sign in with your new password.',
        notificationStatus
      });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/admin/branches', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getAdministrationRepository(res);
      if (!repository) {
        res.status(501).json({ error: { code: 'ADMINISTRATION_UNAVAILABLE', message: 'Branch administration is unavailable in this runtime.' } });
        return;
      }
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.listBranches(user.id) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/admin/branches', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getAdministrationRepository(res);
      if (!repository) {
        res.status(501).json({ error: { code: 'ADMINISTRATION_UNAVAILABLE', message: 'Branch administration is unavailable in this runtime.' } });
        return;
      }
      const input = createBranchSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.status(201).json({ data: await repository.createBranch(user.id, input) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/admin/branches/:branchId', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getAdministrationRepository(res);
      if (!repository) {
        res.status(501).json({ error: { code: 'ADMINISTRATION_UNAVAILABLE', message: 'Branch administration is unavailable in this runtime.' } });
        return;
      }
      const branchId = z.string().trim().min(1).max(64).parse(req.params.branchId);
      const input = updateBranchSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.updateBranch(user.id, branchId, input) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/admin/members', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getAdministrationRepository(res);
      if (!repository) {
        res.status(501).json({ error: { code: 'ADMINISTRATION_UNAVAILABLE', message: 'Member administration is unavailable in this runtime.' } });
        return;
      }
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.listMembers(user.id) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/admin/members', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getAdministrationRepository(res);
      if (!repository) {
        res.status(501).json({ error: { code: 'ADMINISTRATION_UNAVAILABLE', message: 'Member administration is unavailable in this runtime.' } });
        return;
      }
      const input = createMemberSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.status(201).json({ data: await repository.createMember(user.id, input) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/admin/members/:memberId', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getAdministrationRepository(res);
      if (!repository) {
        res.status(501).json({ error: { code: 'ADMINISTRATION_UNAVAILABLE', message: 'Member administration is unavailable in this runtime.' } });
        return;
      }
      const memberId = z.string().trim().min(1).max(64).parse(req.params.memberId);
      const input = updateMemberSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.updateMember(user.id, memberId, input) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/admin/roles', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getRequestRepositories(deps, res).customRoles;
      if (!repository) {
        res.status(501).json({ error: { code: 'CUSTOM_ROLES_UNAVAILABLE', message: 'Custom role administration is unavailable in this runtime.' } });
        return;
      }
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.list(user.id) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/admin/roles', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getRequestRepositories(deps, res).customRoles;
      if (!repository) {
        res.status(501).json({ error: { code: 'CUSTOM_ROLES_UNAVAILABLE', message: 'Custom role administration is unavailable in this runtime.' } });
        return;
      }
      const input = createCustomRoleSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.status(201).json({ data: await repository.create(user.id, input) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/admin/roles/:roleId', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getRequestRepositories(deps, res).customRoles;
      if (!repository) {
        res.status(501).json({ error: { code: 'CUSTOM_ROLES_UNAVAILABLE', message: 'Custom role administration is unavailable in this runtime.' } });
        return;
      }
      const roleId = z.string().trim().min(1).max(64).parse(req.params.roleId);
      const input = updateCustomRoleSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.update(user.id, roleId, input) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/admin/members/:memberId/role', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getRequestRepositories(deps, res).customRoles;
      if (!repository) {
        res.status(501).json({ error: { code: 'CUSTOM_ROLES_UNAVAILABLE', message: 'Custom role administration is unavailable in this runtime.' } });
        return;
      }
      const memberId = z.string().trim().min(1).max(64).parse(req.params.memberId);
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await repository.getMemberAssignment(user.id, memberId) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/admin/members/:memberId/role', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getRequestRepositories(deps, res).customRoles;
      if (!repository) {
        res.status(501).json({ error: { code: 'CUSTOM_ROLES_UNAVAILABLE', message: 'Custom role administration is unavailable in this runtime.' } });
        return;
      }
      const memberId = z.string().trim().min(1).max(64).parse(req.params.memberId);
      const input = assignCustomRoleSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      res.json({
        data: await repository.assignMemberRole(user.id, memberId, input.roleId, input.branchIds)
      });
    } catch (error) { next(error); }
  });

  app.delete('/api/v1/admin/members/:memberId/role', requireAuthentication, requireBusinessOwner, async (req, res, next) => {
    try {
      const repository = getRequestRepositories(deps, res).customRoles;
      if (!repository) {
        res.status(501).json({ error: { code: 'CUSTOM_ROLES_UNAVAILABLE', message: 'Custom role administration is unavailable in this runtime.' } });
        return;
      }
      const memberId = z.string().trim().min(1).max(64).parse(req.params.memberId);
      const user = getAuthenticatedUser(req, res);
      await repository.revokeMemberRole(user.id, memberId);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/v1/products', requireAuthentication, requirePermission('catalogue:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      res.json({ data: await getRequestRepositories(deps, res).products.list(user.businessId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/products', requireAuthentication, requirePermission('catalogue:write'), async (req, res, next) => {
    try {
      const input = createProductSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const product = await getRequestRepositories(deps, res).products.create(user.businessId, input);
      res.status(201).json({ data: product });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/products/:productId', requireAuthentication, requirePermission('catalogue:write'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const input = updateProductSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const product = await getRequestRepositories(deps, res).products.update(user.businessId, productId, input);
      if (!product) {
        res.status(404).json({
          error: { code: 'PRODUCT_NOT_FOUND', message: 'The selected product was not found in this business.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      res.json({ data: product });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/products/:productId/image', requireAuthentication, requirePermission('catalogue:read'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const user = getAuthenticatedUser(req, res);
      const image = await getRequestRepositories(deps, res).products.getImage(user.businessId, productId);
      res.json({ data: image ? { contentType: image.contentType, dataBase64: image.dataBase64 } : null });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/products/:productId/image', requireAuthentication, requirePermission('catalogue:write'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const input = productImageSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const bytes = Buffer.from(input.dataBase64, 'base64');
      const validBase64 = bytes.length > 0 && bytes.toString('base64') === input.dataBase64;
      const signatureMatches =
        (input.contentType === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
        (input.contentType === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
        (input.contentType === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP');
      if (!validBase64 || bytes.length > 1_500_000 || !signatureMatches) {
        res.status(400).json({
          error: { code: 'INVALID_PRODUCT_IMAGE', message: 'Choose a valid JPEG, PNG or WebP image smaller than 1.5 MB.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      const image = await getRequestRepositories(deps, res).products.setImage(user.businessId, productId, input);
      if (!image) {
        res.status(404).json({
          error: { code: 'PRODUCT_NOT_FOUND', message: 'The selected product was not found in this business.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      res.json({ data: { contentType: image.contentType, dataBase64: image.dataBase64 } });
    } catch (error) { next(error); }
  });

  app.delete('/api/v1/products/:productId/image', requireAuthentication, requirePermission('catalogue:write'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const user = getAuthenticatedUser(req, res);
      const product = await getRequestRepositories(deps, res).products.getById(user.businessId, productId);
      if (!product) {
        res.status(404).json({
          error: { code: 'PRODUCT_NOT_FOUND', message: 'The selected product was not found in this business.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      await getRequestRepositories(deps, res).products.removeImage(user.businessId, productId);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/v1/parties', requireAuthentication, async (req, res, next) => {
    try {
      const kindParam = req.query.kind;
      if (kindParam !== undefined && (typeof kindParam !== 'string' || !partyKinds.includes(kindParam as (typeof partyKinds)[number]))) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Party kind must be customer or supplier.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      const kind = kindParam as 'customer' | 'supplier' | undefined;
      const parsedOptions = z.object({
        page: z.coerce.number().int().min(1).max(100_000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
        search: z.string().trim().max(120).optional(),
        active: z.enum(['true', 'false']).transform(value => value === 'true').optional()
      }).parse({
        page: req.query.page,
        pageSize: req.query.pageSize,
        search: req.query.search,
        active: req.query.active
      });
      const requestedOptions = {
        page: parsedOptions.page,
        pageSize: parsedOptions.pageSize,
        ...(parsedOptions.search !== undefined ? { search: parsedOptions.search } : {}),
        ...(parsedOptions.active !== undefined ? { active: parsedOptions.active } : {})
      };
      const hasListOptions = ['page', 'pageSize', 'search', 'active']
        .some(key => req.query[key] !== undefined);
      const user = getAuthenticatedUser(req, res);
      if (kind) {
        const permission = kind === 'customer' ? 'customers:read' : 'suppliers:read';
        if (!await hasRequestPermission(deps, res, user, getAuthenticatedRequestContext(req, res).branchId, permission)) throw new AuthorizationError();
        if (hasListOptions) {
          const parties = getRequestRepositories(deps, res).parties;
          if (parties.listPaged) {
            res.json({ ...(await parties.listPaged(user.businessId, kind, requestedOptions)) });
            return;
          }
          const search = requestedOptions.search?.toLocaleLowerCase();
          const records = (await parties.list(user.businessId, kind))
            .filter(record =>
              (requestedOptions.active === undefined || record.active === requestedOptions.active) &&
              (!search || [
                record.name, record.email ?? '', record.phone ?? ''
              ].some(value => value.toLocaleLowerCase().includes(search)))
            );
          const offset = (requestedOptions.page - 1) * requestedOptions.pageSize;
          res.json({
            data: records.slice(offset, offset + requestedOptions.pageSize),
            page: requestedOptions.page,
            pageSize: requestedOptions.pageSize,
            total: records.length
          });
          return;
        }
        res.json({ data: await getRequestRepositories(deps, res).parties.list(user.businessId, kind) });
        return;
      }
      const branchId = getAuthenticatedRequestContext(req, res).branchId;
      const allowedKinds = (await Promise.all(partyKinds.map(async partyKind => ({
        partyKind,
        allowed: await hasRequestPermission(
          deps,
          res,
          user,
          branchId,
          partyKind === 'customer' ? 'customers:read' : 'suppliers:read'
        )
      })))).filter(entry => entry.allowed).map(entry => entry.partyKind);
      if (allowedKinds.length === 0) throw new AuthorizationError();
      const parties = getRequestRepositories(deps, res).parties;
      const records = (await Promise.all(allowedKinds.map(partyKind => parties.list(user.businessId, partyKind))))
        .flat()
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      res.json({ data: records.slice(0, 200) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/parties', requireAuthentication, async (req, res, next) => {
    try {
      const input = createPartySchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const permission = input.kind === 'customer' ? 'customers:write' : 'suppliers:write';
      if (!await hasRequestPermission(deps, res, user, getAuthenticatedRequestContext(req, res).branchId, permission)) throw new AuthorizationError();
      res.status(201).json({ data: await getRequestRepositories(deps, res).parties.create(user.businessId, input) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/parties/:partyId', requireAuthentication, async (req, res, next) => {
    try {
      const partyId = z.string().trim().min(1).max(64).parse(req.params.partyId);
      const input = updatePartySchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const parties = getRequestRepositories(deps, res).parties;
      const existing = await parties.getById(user.businessId, partyId);
      if (!existing) throw new PartyNotFoundError();
      const permission = existing.kind === 'customer' ? 'customers:write' : 'suppliers:write';
      if (!await hasRequestPermission(deps, res, user, getAuthenticatedRequestContext(req, res).branchId, permission)) throw new AuthorizationError();
      const updated = await parties.update(user.businessId, partyId, input);
      if (!updated) throw new PartyNotFoundError();
      res.json({ data: updated });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/suppliers/:supplierId/products', requireAuthentication, requirePermission('suppliers:read'), async (req, res, next) => {
    try {
      const supplierId = z.string().trim().min(1).max(64).parse(req.params.supplierId);
      const user = getAuthenticatedUser(req, res);
      const parties = getRequestRepositories(deps, res).parties;
      const supplier = await parties.getById(user.businessId, supplierId);
      if (!supplier || supplier.kind !== 'supplier') throw new PartyNotFoundError();
      if (!parties.listSupplierProducts) {
        res.status(501).json({
          error: { code: 'WORKFLOW_UNAVAILABLE', message: 'Supplier-product relationships are unavailable for this repository.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      res.json({ data: await parties.listSupplierProducts(user.businessId, supplierId) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/suppliers/:supplierId/products/:productId', requireAuthentication, requirePermission('suppliers:write'), async (req, res, next) => {
    try {
      const supplierId = z.string().trim().min(1).max(64).parse(req.params.supplierId);
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const input = supplierProductLinkSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const parties = getRequestRepositories(deps, res).parties;
      const supplier = await parties.getById(user.businessId, supplierId);
      if (!supplier || supplier.kind !== 'supplier') throw new PartyNotFoundError();
      if (!parties.linkSupplierProduct) {
        res.status(501).json({
          error: { code: 'WORKFLOW_UNAVAILABLE', message: 'Supplier-product relationships are unavailable for this repository.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      res.json({ data: await parties.linkSupplierProduct(
        user.businessId, supplierId, productId, input, user.id
      ) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.listBalances(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory/movements', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const productId = req.query.productId;
      if (productId !== undefined && (typeof productId !== 'string' || productId.trim().length === 0 || productId.length > 64)) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'A valid product ID is required.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.listMovements(user.businessId, branchId, productId as string | undefined) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/adjustments', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const input = adjustInventorySchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const result = await getRequestRepositories(deps, res).inventory.adjust({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      });
      res.status(201).json({ data: result });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory/low-stock', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getInventoryControls(res).listLowStock(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/inventory/:productId/low-stock-threshold', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const input = lowStockThresholdSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getInventoryControls(res).setLowStockThreshold({
        ...input,
        businessId: user.businessId,
        branchId,
        productId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory/:productId/units', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const repository = getInventoryControls(res);
      if (!repository.listProductUnitConversions) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await repository.listProductUnitConversions(user.businessId, branchId, productId) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/inventory/:productId/units', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const input = productUnitConversionSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const repository = getInventoryControls(res);
      if (!repository.setProductUnitConversion) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await repository.setProductUnitConversion({
        ...input,
        businessId: user.businessId,
        branchId,
        productId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory/counts', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getInventoryControls(res).listInventoryCounts(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/counts', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const input = startInventoryCountSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getInventoryControls(res).startInventoryCount({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/inventory/counts/:countId/lines/:productId', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const countId = z.string().trim().min(1).max(64).parse(req.params.countId);
      const productId = z.string().trim().min(1).max(64).parse(req.params.productId);
      const input = inventoryCountLineSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getInventoryControls(res).recordInventoryCountLine({
        ...input,
        businessId: user.businessId,
        branchId,
        countId,
        productId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/counts/:countId/submit', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const countId = z.string().trim().min(1).max(64).parse(req.params.countId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const repository = getInventoryControls(res);
      if (!repository.submitInventoryCount) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await repository.submitInventoryCount({
        businessId: user.businessId,
        branchId,
        countId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/counts/:countId/approve', requireAuthentication, requirePermission('inventory:approve'), async (req, res, next) => {
    try {
      const countId = z.string().trim().min(1).max(64).parse(req.params.countId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const repository = getInventoryControls(res);
      if (!repository.approveInventoryCount) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await repository.approveInventoryCount({
        businessId: user.businessId,
        branchId,
        countId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/counts/:countId/reconcile', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const countId = z.string().trim().min(1).max(64).parse(req.params.countId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getInventoryControls(res).reconcileInventoryCount({
        businessId: user.businessId,
        branchId,
        countId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/counts/:countId/cancel', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const countId = z.string().trim().min(1).max(64).parse(req.params.countId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const repository = getInventoryControls(res);
      if (!repository.cancelInventoryCount) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await repository.cancelInventoryCount({
        businessId: user.businessId,
        branchId,
        countId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/counts/:countId/reverse', requireAuthentication, requirePermission('inventory:adjust'), async (req, res, next) => {
    try {
      const countId = z.string().trim().min(1).max(64).parse(req.params.countId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const repository = getInventoryControls(res);
      if (!repository.reverseInventoryCount) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await repository.reverseInventoryCount({
        businessId: user.businessId,
        branchId,
        countId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory/transfers', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.listStockTransfers(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/transfers', requireAuthentication, requirePermission('inventory:transfer'), async (req, res, next) => {
    try {
      const input = createStockTransferSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const sourceBranchId = res.locals.branchId as string;
      if (!user.branchIds.includes(input.destinationBranchId)) throw new BranchAccessError();
      res.status(201).json({ data: await getRequestRepositories(deps, res).inventory.createStockTransfer({
        ...input,
        businessId: user.businessId,
        sourceBranchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/transfers/:transferId/receive', requireAuthentication, requirePermission('inventory:transfer'), async (req, res, next) => {
    try {
      const transferId = z.string().trim().min(1).max(64).parse(req.params.transferId);
      const input = receiveStockTransferSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.receiveStockTransfer({
        ...input,
        businessId: user.businessId,
        branchId,
        transferId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/transfers/:transferId/submit', requireAuthentication, requirePermission('inventory:transfer'), async (req, res, next) => {
    try {
      transferActionSchema.parse(req.body);
      const transferId = z.string().trim().min(1).max(64).parse(req.params.transferId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.submitStockTransfer) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.submitStockTransfer({
        businessId: user.businessId, branchId, transferId, actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/transfers/:transferId/approve', requireAuthentication, requirePermission('inventory:approve'), async (req, res, next) => {
    try {
      transferActionSchema.parse(req.body);
      const transferId = z.string().trim().min(1).max(64).parse(req.params.transferId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.approveStockTransfer) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.approveStockTransfer({
        businessId: user.businessId, branchId, transferId, actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/transfers/:transferId/dispatch', requireAuthentication, requirePermission('inventory:transfer'), async (req, res, next) => {
    try {
      transferActionSchema.parse(req.body);
      const transferId = z.string().trim().min(1).max(64).parse(req.params.transferId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.dispatchStockTransfer) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.dispatchStockTransfer({
        businessId: user.businessId, branchId, transferId, actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/transfers/:transferId/cancel', requireAuthentication, requirePermission('inventory:transfer'), async (req, res, next) => {
    try {
      const input = transferActionSchema.parse(req.body);
      const transferId = z.string().trim().min(1).max(64).parse(req.params.transferId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.cancelStockTransfer) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.cancelStockTransfer({
        businessId: user.businessId, branchId, transferId, actorId: user.id,
        reason: input.reason ?? 'Cancelled by authorized staff'
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/inventory/receivings', requireAuthentication, requirePermission('inventory:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.listReceivings(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/inventory/receivings', requireAuthentication, requirePermission('inventory:receive'), async (req, res, next) => {
    try {
      const input = receiveGoodsSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const result = await getRequestRepositories(deps, res).inventory.receive({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      });
      res.status(201).json({ data: result });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/purchase-orders', requireAuthentication, requirePermission('purchasing:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.listPurchaseOrders(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/purchase-orders', requireAuthentication, requirePermission('purchasing:write'), async (req, res, next) => {
    try {
      const input = createPurchaseOrderSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getRequestRepositories(deps, res).inventory.createPurchaseOrder({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/purchase-orders/:purchaseOrderId', requireAuthentication, requirePermission('purchasing:write'), async (req, res, next) => {
    try {
      const purchaseOrderId = z.string().trim().min(1).max(64).parse(req.params.purchaseOrderId);
      const input = updatePurchaseOrderSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.updatePurchaseOrder({
        ...input,
        businessId: user.businessId,
        branchId,
        purchaseOrderId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/purchase-orders/:purchaseOrderId/approve', requireAuthentication, requirePermission('purchasing:approve'), async (req, res, next) => {
    try {
      const purchaseOrderId = z.string().trim().min(1).max(64).parse(req.params.purchaseOrderId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.approvePurchaseOrder({
        businessId: user.businessId,
        branchId,
        purchaseOrderId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/purchase-orders/:purchaseOrderId/over-receipt-approval', requireAuthentication, requirePermission('purchasing:approve'), async (req, res, next) => {
    try {
      const purchaseOrderId = z.string().trim().min(1).max(64).parse(req.params.purchaseOrderId);
      const input = approvePurchaseOrderOverReceiptSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.approvePurchaseOrderOverReceipt) {
        throw new PostgresInventoryWorkflowUnavailableError();
      }
      res.json({
        data: await inventory.approvePurchaseOrderOverReceipt({
          businessId: user.businessId,
          branchId,
          purchaseOrderId,
          actorId: user.id,
          ...input
        })
      });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/purchase-orders/:purchaseOrderId/cancel', requireAuthentication, requirePermission('purchasing:approve'), async (req, res, next) => {
    try {
      const purchaseOrderId = z.string().trim().min(1).max(64).parse(req.params.purchaseOrderId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.cancelPurchaseOrder({
        businessId: user.businessId,
        branchId,
        purchaseOrderId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/supplier-returns', requireAuthentication, requirePermission('purchasing:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).inventory.listSupplierReturns(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/supplier-returns', requireAuthentication, requirePermission('purchasing:return'), async (req, res, next) => {
    try {
      const input = createSupplierReturnSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getRequestRepositories(deps, res).inventory.returnGoods({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/supplier-returns/:supplierReturnId/approve', requireAuthentication, requirePermission('purchasing:approve'), async (req, res, next) => {
    try {
      const supplierReturnId = z.string().trim().min(1).max(64).parse(req.params.supplierReturnId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.approveSupplierReturn) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.approveSupplierReturn({
        businessId: user.businessId, branchId, supplierReturnId, actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/supplier-returns/:supplierReturnId/settlements', requireAuthentication, requirePermission('purchasing:read'), async (req, res, next) => {
    try {
      const supplierReturnId = z.string().trim().min(1).max(64).parse(req.params.supplierReturnId);
      const options = z.object({
        page: z.coerce.number().int().min(1).max(100_000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50)
      }).parse(req.query);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      const supplierReturn = (await inventory.listSupplierReturns(user.businessId, branchId))
        .find(record => record.id === supplierReturnId);
      if (!supplierReturn) throw new SupplierReturnNotFoundError();
      if (!inventory.listSupplierReturnSettlements) {
        throw new PostgresInventoryWorkflowUnavailableError();
      }
      res.json({
        ...(await inventory.listSupplierReturnSettlements(
          user.businessId, branchId, supplierReturnId, options
        )),
        page: options.page,
        pageSize: options.pageSize
      });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/supplier-returns/:supplierReturnId/settlements', requireAuthentication, requirePermission('purchasing:return'), async (req, res, next) => {
    try {
      const supplierReturnId = z.string().trim().min(1).max(64).parse(req.params.supplierReturnId);
      const input = supplierReturnSettlementSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.settleSupplierReturn) throw new PostgresInventoryWorkflowUnavailableError();
      res.status(201).json({ data: await inventory.settleSupplierReturn({
        businessId: user.businessId, branchId, supplierReturnId, actorId: user.id, ...input
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/supplier-returns/settlements/:settlementId/reverse', requireAuthentication, requirePermission('purchasing:approve'), async (req, res, next) => {
    try {
      const settlementId = z.string().trim().min(1).max(64).parse(req.params.settlementId);
      const input = supplierReturnSettlementReverseSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.reverseSupplierReturnSettlement) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.reverseSupplierReturnSettlement({
        businessId: user.businessId, branchId, settlementId, actorId: user.id, ...input
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/suppliers/:supplierId/purchases', requireAuthentication, requirePermission('purchasing:read'), async (req, res, next) => {
    try {
      const supplierId = z.string().trim().min(1).max(64).parse(req.params.supplierId);
      const options = z.object({
        page: z.coerce.number().int().min(1).max(100_000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50)
      }).parse(req.query);
      const user = getAuthenticatedUser(req, res);
      const parties = getRequestRepositories(deps, res).parties;
      const inventory = getRequestRepositories(deps, res).inventory;
      const supplier = await parties.getById(user.businessId, supplierId);
      if (!supplier || supplier.kind !== 'supplier') throw new PartyNotFoundError();
      const branchId = res.locals.branchId as string;
      if (!inventory.listSupplierPurchaseHistory) {
        res.status(501).json({
          error: { code: 'WORKFLOW_UNAVAILABLE', message: 'Supplier purchase history is unavailable for this repository.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      res.json({
        ...(await inventory.listSupplierPurchaseHistory(
          user.businessId, branchId, supplierId, options
        )),
        page: options.page,
        pageSize: options.pageSize
      });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/suppliers/:supplierId/statement', requireAuthentication, requirePermission('purchasing:read'), async (req, res, next) => {
    try {
      const supplierId = z.string().trim().min(1).max(64).parse(req.params.supplierId);
      const options = z.object({
        page: z.coerce.number().int().min(1).max(100_000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50)
      }).parse(req.query);
      const user = getAuthenticatedUser(req, res);
      const parties = getRequestRepositories(deps, res).parties;
      const inventory = getRequestRepositories(deps, res).inventory;
      const supplier = await parties.getById(user.businessId, supplierId);
      if (!supplier || supplier.kind !== 'supplier') throw new PartyNotFoundError();
      const branchId = res.locals.branchId as string;
      if (!inventory.getSupplierAccountStatement) {
        res.status(501).json({
          error: { code: 'WORKFLOW_UNAVAILABLE', message: 'Supplier account statements are unavailable for this repository.', request_id: randomUUID(), field_errors: [] }
        });
        return;
      }
      res.json({
        data: await inventory.getSupplierAccountStatement(
          user.businessId, branchId, supplierId, options
        ),
        page: options.page,
        pageSize: options.pageSize
      });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/suppliers/:supplierId/payable-settlements', requireAuthentication, requirePermission('purchasing:read'), async (req, res, next) => {
    try {
      const supplierId = z.string().trim().min(1).max(64).parse(req.params.supplierId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.listSupplierPayableSettlements) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.listSupplierPayableSettlements(user.businessId, branchId, supplierId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/suppliers/payable-settlements', requireAuthentication, requirePermission('purchasing:write'), async (req, res, next) => {
    try {
      const input = supplierPayableSettlementSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.settleSupplierPayable) throw new PostgresInventoryWorkflowUnavailableError();
      res.status(201).json({ data: await inventory.settleSupplierPayable({
        businessId: user.businessId, branchId, actorId: user.id, ...input
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/suppliers/payable-settlements/:settlementId/reverse', requireAuthentication, requirePermission('purchasing:approve'), async (req, res, next) => {
    try {
      const settlementId = z.string().trim().min(1).max(64).parse(req.params.settlementId);
      const input = supplierPayableSettlementReverseSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const inventory = getRequestRepositories(deps, res).inventory;
      if (!inventory.reverseSupplierPayableSettlement) throw new PostgresInventoryWorkflowUnavailableError();
      res.json({ data: await inventory.reverseSupplierPayableSettlement({
        businessId: user.businessId, branchId, settlementId, actorId: user.id, ...input
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/tax/policy', requireAuthentication, requirePermission('tax:read'), async (_req, res, next) => {
    try {
      const user = res.locals.user as AuthenticatedUser;
      res.json({ data: await getRequestRepositories(deps, res).sales.getTaxPolicy(user.businessId) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/tax/policy', requireAuthentication, requirePermission('tax:configure'), async (req, res, next) => {
    try {
      const input = taxPolicySchema.parse(req.body);
      const user = res.locals.user as AuthenticatedUser;
      res.json({ data: await getRequestRepositories(deps, res).sales.setTaxPolicy(user.businessId, user.id, input) });
    } catch (error) { next(error); }
  });

  app.delete('/api/v1/tax/policy', requireAuthentication, requirePermission('tax:configure'), async (_req, res, next) => {
    try {
      const user = res.locals.user as AuthenticatedUser;
      await getRequestRepositories(deps, res).sales.clearTaxPolicy(user.businessId);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/v1/tax/classes', requireAuthentication, requirePermission('tax:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.listTaxClasses) {
        res.status(501).json({ error: { code: 'POSTGRES_FINANCIAL_WORKFLOW_UNAVAILABLE', message: 'Tax classes are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.json({ data: await sales.listTaxClasses(user.businessId) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/tax/classes', requireAuthentication, requirePermission('tax:configure'), async (req, res, next) => {
    try {
      const input = taxClassSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.upsertTaxClass) {
        res.status(501).json({ error: { code: 'POSTGRES_FINANCIAL_WORKFLOW_UNAVAILABLE', message: 'Tax classes are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.json({ data: await sales.upsertTaxClass(user.businessId, user.id, input) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/registers/current', requireAuthentication, requirePermission('registers:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).sales.getCurrentShift(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/registers/open', requireAuthentication, requirePermission('registers:manage'), async (req, res, next) => {
    try {
      const input = openShiftSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getRequestRepositories(deps, res).sales.openShift({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/registers/close', requireAuthentication, requirePermission('registers:manage'), async (req, res, next) => {
    try {
      const input = closeShiftSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).sales.closeShift({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/sales/holds', requireAuthentication, requirePermission('sales:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).sales.listHeldSales(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/sales/holds', requireAuthentication, requirePermission('sales:create'), async (req, res, next) => {
    try {
      const input = holdSaleSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getRequestRepositories(deps, res).sales.holdSale({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/sales/holds/:heldSaleId/cancel', requireAuthentication, requirePermission('sales:create'), async (req, res, next) => {
    try {
      const heldSaleId = z.string().trim().min(1).max(64).parse(req.params.heldSaleId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).sales.cancelHeldSale({
        businessId: user.businessId,
        branchId,
        heldSaleId,
        actorId: user.id,
        canCancelOthers: await hasRequestPermission(
          deps,
          res,
          user,
          getAuthenticatedRequestContext(req, res).branchId,
          'sales:cancel_any'
        )
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/sales', requireAuthentication, requirePermission('sales:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).sales.listSales(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/sale-refunds', requireAuthentication, requirePermission('sales:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.json({ data: await getRequestRepositories(deps, res).sales.listSaleRefunds(user.businessId, branchId) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/sales', requireAuthentication, requirePermission('sales:create'), async (req, res, next) => {
    try {
      const input = checkoutSaleSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getRequestRepositories(deps, res).sales.checkout({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/sales/:saleId/refunds', requireAuthentication, requirePermission('sales:refund'), async (req, res, next) => {
    try {
      const input = refundSaleSchema.parse(req.body);
      const saleId = z.string().trim().min(1).max(64).parse(req.params.saleId);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      res.status(201).json({ data: await getRequestRepositories(deps, res).sales.refundSale({
        ...input,
        saleId,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/payments/callback', requireAuthentication, requirePermission('sales:create'), async (req, res, next) => {
    try {
      const input = paymentCallbackSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.confirmPaymentCallback) {
        res.status(501).json({ error: { code: 'POSTGRES_PAYMENT_WORKFLOW_UNAVAILABLE', message: 'Payment callbacks are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.json({ data: await sales.confirmPaymentCallback({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/payments/reverse', requireAuthentication, requirePermission('sales:refund'), async (req, res, next) => {
    try {
      const input = paymentReversalSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.reversePayment) {
        res.status(501).json({ error: { code: 'POSTGRES_PAYMENT_WORKFLOW_UNAVAILABLE', message: 'Payment reversals are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.status(201).json({ data: await sales.reversePayment({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.post('/api/v1/customers/repayments', requireAuthentication, requirePermission('customers:write'), async (req, res, next) => {
    try {
      const input = customerRepaymentSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.repayCustomerAccount) {
        res.status(501).json({ error: { code: 'POSTGRES_CUSTOMER_WORKFLOW_UNAVAILABLE', message: 'Customer repayments are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.status(201).json({ data: await sales.repayCustomerAccount({
        ...input,
        businessId: user.businessId,
        branchId,
        actorId: user.id
      }) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/reports/financial-summary', requireAuthentication, requirePermission('sales:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const dateFrom = z.string().datetime().parse(req.query.from);
      const dateTo = z.string().datetime().parse(req.query.to);
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.getFinancialSummary) {
        res.status(501).json({ error: { code: 'POSTGRES_REPORTING_WORKFLOW_UNAVAILABLE', message: 'Financial summaries are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.json({ data: await sales.getFinancialSummary(user.businessId, branchId, dateFrom, dateTo) });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/reports/analytics', requireAuthentication, requirePermission('sales:read'), async (req, res, next) => {
    try {
      const input = salesAnalyticsQuerySchema.parse(req.query);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.getSalesAnalytics) {
        res.status(501).json({ error: { code: 'POSTGRES_ANALYTICS_UNAVAILABLE', message: 'Product and trend analytics are unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      const analytics = await sales.getSalesAnalytics(
        user.businessId,
        branchId,
        input.from,
        input.to,
        input.granularity,
        input.search,
        input.category
      );
      const branchPerformance = await Promise.all(user.branchIds.map(async candidateBranchId => {
        if (!await hasRequestPermission(deps, res, user, candidateBranchId, 'sales:read')) return null;
        const branchSales = candidateBranchId === branchId
          ? sales
          : deps.postgresRepositoriesForRequest?.(user, candidateBranchId).sales;
        if (!branchSales?.getFinancialSummary) return null;
        const summary = await branchSales.getFinancialSummary(
          user.businessId, candidateBranchId, input.from, input.to
        );
        return {
          branchId: candidateBranchId,
          branchName: summary.branchName,
          netSalesMinor: summary.netSalesMinor,
          transactionCount: summary.totalTransactions,
          cashCollectedMinor: summary.cashCollectedMinor,
          mpesaCollectedMinor: summary.mpesaCollectedMinor
        };
      }));
      res.json({ data: { ...analytics, branchPerformance: branchPerformance.filter(item => item !== null) } });
    } catch (error) { next(error); }
  });

  app.get('/api/v1/workspace-drafts/:key', requireAuthentication, async (req, res, next) => {
    try {
      const key = workspaceDraftKeySchema.parse(req.params.key);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.getWorkspaceDraft) {
        res.status(501).json({ error: { code: 'WORKSPACE_DRAFTS_UNAVAILABLE', message: 'Draft recovery is unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.json({ data: await sales.getWorkspaceDraft(user.businessId, branchId, user.id, key) });
    } catch (error) { next(error); }
  });

  app.put('/api/v1/workspace-drafts/:key', requireAuthentication, async (req, res, next) => {
    try {
      const key = workspaceDraftKeySchema.parse(req.params.key);
      const input = workspaceDraftSaveSchema.parse(req.body);
      if (Buffer.byteLength(JSON.stringify(input.payload), 'utf8') > 128 * 1024) {
        res.status(413).json({ error: { code: 'WORKSPACE_DRAFT_TOO_LARGE', message: 'Drafts cannot exceed 128 KiB.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.saveWorkspaceDraft) {
        res.status(501).json({ error: { code: 'WORKSPACE_DRAFTS_UNAVAILABLE', message: 'Draft recovery is unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      const saved = await sales.saveWorkspaceDraft(
        user.businessId, branchId, user.id, key, input.payload, input.expectedRevision
      );
      res.status(input.expectedRevision === 0 ? 201 : 200).json({ data: saved });
    } catch (error) { next(error); }
  });

  app.delete('/api/v1/workspace-drafts/:key', requireAuthentication, async (req, res, next) => {
    try {
      const key = workspaceDraftKeySchema.parse(req.params.key);
      const input = workspaceDraftDeleteSchema.parse(req.body);
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.deleteWorkspaceDraft) {
        res.status(501).json({ error: { code: 'WORKSPACE_DRAFTS_UNAVAILABLE', message: 'Draft recovery is unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      await sales.deleteWorkspaceDraft(
        user.businessId, branchId, user.id, key, input.expectedRevision
      );
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/v1/reports/audit-logs', requireAuthentication, requirePermission('sales:read'), async (req, res, next) => {
    try {
      const user = getAuthenticatedUser(req, res);
      const branchId = res.locals.branchId as string;
      const dateFrom = z.string().datetime().parse(req.query.from);
      const dateTo = z.string().datetime().parse(req.query.to);
      const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit);
      const sales = getRequestRepositories(deps, res).sales;
      if (!sales.listAuditLogs) {
        res.status(501).json({ error: { code: 'AUDIT_LOGS_UNAVAILABLE', message: 'Audit-log reporting is unavailable in this runtime.', request_id: randomUUID(), field_errors: [] } });
        return;
      }
      res.json({ data: await sales.listAuditLogs(user.businessId, branchId, dateFrom, dateTo, limit) });
    } catch (error) { next(error); }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'The requested resource was not found.' } });
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const requestId = randomUUID();
    if (error instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Please check the submitted fields.',
          request_id: requestId,
          field_errors: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }))
        }
      });
      return;
    }
    if (error instanceof AuthenticationError || error instanceof AuthenticationRequiredError) {
      res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof AuthorizationError || error instanceof StockTransferBranchMismatchError) {
      res.status(403).json({
        error: {
          code: error instanceof BranchAccessError || error instanceof StockTransferBranchMismatchError ? 'BRANCH_FORBIDDEN' : 'FORBIDDEN',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof IdentityWorkflowAuthorizationError) {
      res.status(403).json({
        error: { code: 'IDENTITY_WORKFLOW_FORBIDDEN', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof IdentityWorkflowRateLimitError) {
      res.status(429).json({
        error: { code: 'IDENTITY_WORKFLOW_RATE_LIMITED', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof IdentityInvitationConflictError) {
      res.status(409).json({
        error: { code: 'INVITATION_CONFLICT', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof IdentityInvitationError || error instanceof PasswordRecoveryError) {
      res.status(400).json({
        error: {
          code: error instanceof PasswordRecoveryError ? 'PASSWORD_RECOVERY_INVALID' : 'INVITATION_INVALID',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof EmailDeliveryError) {
      res.status(503).json({
        error: { code: 'EMAIL_DELIVERY_UNAVAILABLE', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof HeldSaleOwnershipError) {
      res.status(403).json({
        error: { code: 'HELD_SALE_OWNERSHIP_FORBIDDEN', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof WorkspaceDraftConflictError) {
      res.status(409).json({
        error: {
          code: 'WORKSPACE_DRAFT_CONFLICT',
          message: error.message,
          request_id: requestId,
          field_errors: [],
          current_revision: error.currentRevision
        }
      });
      return;
    }
    if (error instanceof ResourceConflictError) {
      res.status(409).json({
        error: { code: 'RESOURCE_CONFLICT', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof AdministrationInputError) {
      res.status(400).json({
        error: { code: 'ADMINISTRATION_INPUT_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof AdministrationNotFoundError) {
      res.status(404).json({
        error: { code: 'ADMINISTRATION_RESOURCE_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof CustomRoleAssignmentInputError) {
      res.status(400).json({
        error: { code: 'CUSTOM_ROLE_ASSIGNMENT_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof CustomRoleAssignmentNotFoundError) {
      res.status(404).json({
        error: { code: 'CUSTOM_ROLE_ASSIGNMENT_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof PostgresInventoryWorkflowUnavailableError) {
      res.status(501).json({
        error: { code: 'INVENTORY_WORKFLOW_UNAVAILABLE', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof InventoryQuantityPrecisionError) {
      res.status(400).json({
        error: { code: 'INVENTORY_QUANTITY_PRECISION_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof InventoryUnitConversionError) {
      res.status(400).json({
        error: { code: 'INVENTORY_UNIT_CONVERSION_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof InventoryCountNotFoundError) {
      res.status(404).json({
        error: { code: 'INVENTORY_COUNT_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof InventoryCountApprovalError) {
      res.status(403).json({
        error: { code: 'INVENTORY_COUNT_APPROVAL_FORBIDDEN', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof InventoryCountStateError || error instanceof InventoryReconciliationError) {
      res.status(409).json({
        error: {
          code: error instanceof InventoryReconciliationError ? 'INVENTORY_COUNT_RECONCILIATION_CONFLICT' : 'INVENTORY_COUNT_INVALID_STATE',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof InventoryProductNotFoundError || error instanceof StockTransferNotFoundError) {
      res.status(404).json({
        error: {
          code: error instanceof InventoryProductNotFoundError ? 'PRODUCT_NOT_FOUND' : 'STOCK_TRANSFER_NOT_FOUND',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof InsufficientStockError || error instanceof IdempotencyConflictError) {
      res.status(409).json({
        error: {
          code: error instanceof InsufficientStockError ? 'INSUFFICIENT_STOCK' : 'IDEMPOTENCY_CONFLICT',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof SupplierNotFoundError) {
      res.status(404).json({
        error: { code: 'SUPPLIER_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof PurchaseOrderNotFoundError) {
      res.status(404).json({
        error: { code: 'PURCHASE_ORDER_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof SupplierReturnReceivingNotFoundError) {
      res.status(404).json({
        error: { code: 'RECEIVING_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof SupplierReturnNotFoundError) {
      res.status(404).json({
        error: { code: 'SUPPLIER_RETURN_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof PartyNotFoundError) {
      res.status(404).json({
        error: { code: 'PARTY_NOT_FOUND', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof DuplicateReceivingDocumentError) {
      res.status(409).json({
        error: { code: 'DUPLICATE_RECEIVING_DOCUMENT', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof ReceivingAmountError) {
      res.status(400).json({
        error: { code: 'RECEIVING_AMOUNT_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof PurchaseOrderAmountError) {
      res.status(400).json({
        error: { code: 'PURCHASE_ORDER_AMOUNT_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof SupplierReturnAmountError) {
      res.status(400).json({
        error: { code: 'SUPPLIER_RETURN_AMOUNT_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (
      error instanceof SupplierReturnLineMismatchError ||
      error instanceof SupplierReturnQuantityExceededError ||
      error instanceof SupplierReturnInsufficientStockError
    ) {
      res.status(409).json({
        error: {
          code: error instanceof SupplierReturnLineMismatchError ? 'SUPPLIER_RETURN_LINE_INVALID'
            : error instanceof SupplierReturnQuantityExceededError ? 'SUPPLIER_RETURN_QUANTITY_EXCEEDED'
              : 'SUPPLIER_RETURN_INSUFFICIENT_STOCK',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (
      error instanceof PurchaseOrderStateError ||
      error instanceof PurchaseOrderSupplierMismatchError ||
      error instanceof PurchaseOrderLineMismatchError ||
      error instanceof PurchaseOrderQuantityExceededError ||
      error instanceof StockTransferStateError ||
      error instanceof StockTransferLineMismatchError ||
      error instanceof StockTransferQuantityExceededError ||
      error instanceof StockTransferInsufficientStockError
    ) {
      res.status(409).json({
        error: {
          code: error instanceof StockTransferStateError ? 'STOCK_TRANSFER_INVALID_STATE'
            : error instanceof StockTransferLineMismatchError ? 'STOCK_TRANSFER_LINE_INVALID'
              : error instanceof StockTransferQuantityExceededError ? 'STOCK_TRANSFER_QUANTITY_EXCEEDED'
                : error instanceof StockTransferInsufficientStockError ? 'STOCK_TRANSFER_INSUFFICIENT_STOCK'
                  : error instanceof PurchaseOrderQuantityExceededError ? 'PURCHASE_ORDER_QUANTITY_EXCEEDED'
            : error instanceof PurchaseOrderSupplierMismatchError ? 'PURCHASE_ORDER_SUPPLIER_MISMATCH'
              : error instanceof PurchaseOrderLineMismatchError ? 'PURCHASE_ORDER_LINE_MISMATCH'
                : 'PURCHASE_ORDER_INVALID_STATE',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof SaleProductNotFoundError || error instanceof SaleCustomerNotFoundError) {
      res.status(404).json({
        error: {
          code: error instanceof SaleProductNotFoundError ? 'PRODUCT_NOT_FOUND' : 'CUSTOMER_NOT_FOUND',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof SaleRefundNotFoundError || error instanceof HeldSaleNotFoundError) {
      res.status(404).json({
        error: {
          code: error instanceof SaleRefundNotFoundError ? 'SALE_NOT_FOUND' : 'HELD_SALE_NOT_FOUND',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (
      error instanceof RegisterAlreadyOpenError ||
      error instanceof RegisterShiftClosedError ||
      error instanceof RegisterShiftRequiredError ||
      error instanceof SaleRefundRegisterRequiredError ||
      error instanceof SaleIdempotencyConflictError ||
      error instanceof SaleRefundIdempotencyConflictError ||
      error instanceof HeldSaleConflictError ||
      error instanceof HeldSaleIdempotencyConflictError ||
      error instanceof InsufficientTenderError ||
      error instanceof SaleInsufficientStockError ||
      error instanceof SaleRefundInsufficientCashError ||
      error instanceof SaleRefundLineMismatchError ||
      error instanceof SaleRefundQuantityExceededError
    ) {
      res.status(409).json({
        error: {
          code: error instanceof RegisterAlreadyOpenError ? 'REGISTER_ALREADY_OPEN'
            : error instanceof RegisterShiftClosedError ? 'REGISTER_SHIFT_CLOSED'
              : error instanceof RegisterShiftRequiredError ? 'REGISTER_SHIFT_REQUIRED'
                : error instanceof SaleRefundRegisterRequiredError ? 'REFUND_REGISTER_REQUIRED'
                  : error instanceof SaleIdempotencyConflictError || error instanceof SaleRefundIdempotencyConflictError || error instanceof HeldSaleIdempotencyConflictError ? 'IDEMPOTENCY_CONFLICT'
                    : error instanceof HeldSaleConflictError ? 'HELD_SALE_NOT_OPEN'
                    : error instanceof InsufficientTenderError ? 'INSUFFICIENT_TENDER'
                      : error instanceof SaleInsufficientStockError ? 'INSUFFICIENT_STOCK'
                        : error instanceof SaleRefundInsufficientCashError ? 'REFUND_CASH_UNAVAILABLE'
                          : error instanceof SaleRefundLineMismatchError ? 'REFUND_LINE_INVALID'
                            : 'REFUND_QUANTITY_EXCEEDED',
          message: error.message,
          request_id: requestId,
          field_errors: []
        }
      });
      return;
    }
    if (error instanceof SaleCreditLimitExceededError) {
      res.status(409).json({
        error: { code: 'CUSTOMER_CREDIT_LIMIT_EXCEEDED', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    if (error instanceof SaleAmountError) {
      res.status(400).json({
        error: { code: 'SALE_AMOUNT_INVALID', message: error.message, request_id: requestId, field_errors: [] }
      });
      return;
    }
    // Detailed errors belong in protected server logs, not in client responses.
    console.error(`[${requestId}] API request failed`, error);
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', request_id: requestId, field_errors: [] }
    });
  };
  app.use(errorHandler);
  return app;
}
