import { z } from 'zod';
import type { BusinessRole } from './authorization.js';

export const setupOwnerSchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(12).max(128)
}).strict();

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(1).max(128)
}).strict();

export type SetupOwnerInput = z.infer<typeof setupOwnerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export interface LoginAttemptContext {
  clientIp?: string;
}

export interface AuthenticatedUser {
  id: string;
  businessId: string;
  fullName: string;
  email: string;
  role: BusinessRole;
  branchIds: string[];
}

export interface AuthSession {
  token: string;
  user: AuthenticatedUser;
}

export interface RegistrationAccepted {
  status: 'accepted';
  message: string;
}

export interface AuthService {
  isSetupRequired(): Promise<boolean>;
  setupOwner(input: SetupOwnerInput): Promise<AuthSession | RegistrationAccepted>;
  registerBusiness(input: SetupOwnerInput): Promise<AuthSession | RegistrationAccepted>;
  login(input: LoginInput, context?: LoginAttemptContext): Promise<AuthSession>;
  authenticate(token: string): Promise<AuthenticatedUser | null>;
  logout(token: string): Promise<void>;
}

export class AuthenticationError extends Error {
  constructor() {
    super('Email or password is incorrect.');
    this.name = 'AuthenticationError';
  }
}

export class AuthenticationRequiredError extends Error {
  constructor() {
    super('Sign in to continue.');
    this.name = 'AuthenticationRequiredError';
  }
}

export class AuthorizationError extends Error {
  constructor(message = 'You do not have permission to perform this action.') {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class BranchAccessError extends AuthorizationError {
  constructor() {
    super('You are not assigned to an accessible branch.');
    this.name = 'BranchAccessError';
  }
}
