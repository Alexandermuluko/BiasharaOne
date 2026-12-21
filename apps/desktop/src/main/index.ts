import { app, BrowserWindow, ipcMain, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createWorker } from 'tesseract.js';

const API_BASE_URL = process.env.BIASHARAONE_API_URL ?? 'http://127.0.0.1:4310';
const require = createRequire(import.meta.url);
let mainWindow: BrowserWindow | null = null;
let apiToken: string | null = null;
let activeBranchId: string | null = null;
const rememberedCredentialsFile = () => join(app.getPath('userData'), 'remembered-credentials.enc');

function apiUnavailableError(): Error {
  return new Error(
    `Cannot reach the BiasharaOne API at ${API_BASE_URL}. Check that PostgreSQL is running and POSTGRES_RUNTIME_URL is configured in the BiasharaOne project's .env file, then restart the app with "npm run dev".`
  );
}

async function fetchApiResponse(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE_URL}${path}`, init);
  } catch (error) {
    if (error instanceof TypeError) throw apiUnavailableError();
    throw error;
  }
}

type AuthenticatedUser = {
  id: string;
  businessId: string;
  fullName: string;
  email: string;
  role: 'owner' | 'branch_manager' | 'cashier' | 'inventory_officer' | 'accountant' | 'auditor' | 'member';
  branchIds: string[];
};

function isAuthenticatedUser(value: unknown): value is AuthenticatedUser {
  if (!value || typeof value !== 'object') return false;
  const user = value as Record<string, unknown>;
  return typeof user.id === 'string' &&
    typeof user.businessId === 'string' &&
    typeof user.fullName === 'string' &&
    typeof user.email === 'string' &&
    ['owner', 'branch_manager', 'cashier', 'inventory_officer', 'accountant', 'auditor', 'member'].includes(String(user.role)) &&
    Array.isArray(user.branchIds) &&
    user.branchIds.every(branchId => typeof branchId === 'string');
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const senderFrame = event.senderFrame;
  if (
    !mainWindow ||
    BrowserWindow.fromWebContents(event.sender) !== mainWindow ||
    !senderFrame ||
    senderFrame.url !== mainWindow.webContents.getURL()
  ) {
    throw new Error('This application action is not available to the current window.');
  }
}

function getBearerToken(event: IpcMainInvokeEvent): string | null {
  assertTrustedSender(event);
  return apiToken;
}

function getBranchHeaders(branchId = activeBranchId): Record<string, string> {
  return branchId ? { 'X-Branch-Id': branchId } : {};
}

function validateStringFields(input: unknown, requiredFields: string[], optionalFields: string[] = []): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid request data.');
  const record = input as Record<string, unknown>;
  for (const field of requiredFields) {
    if (typeof record[field] !== 'string' || record[field].trim().length === 0) throw new Error(`Enter a valid ${field}.`);
  }
  for (const field of optionalFields) {
    if (record[field] !== undefined && typeof record[field] !== 'string') throw new Error(`Enter a valid ${field}.`);
  }
  return record;
}

async function getApiError(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json() as { error?: { message?: unknown } };
    if (typeof body.error?.message === 'string') return new Error(body.error.message);
  } catch {
    return new Error(fallback);
  }
  return new Error(fallback);
}

async function requestApi(
  event: IpcMainInvokeEvent,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  input: unknown,
  fallback: string
): Promise<unknown> {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to continue.');
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      ...(input === undefined ? {} : { 'Content-Type': 'application/json' }),
      Authorization: `Bearer ${token}`,
      ...getBranchHeaders()
    },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw await getApiError(response, fallback);
  if (response.status === 204) return null;
  return response.json();
}

async function requestPublicApi(
  path: string,
  input: unknown,
  fallback: string,
  includeSession = false
): Promise<unknown> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(includeSession && apiToken ? { Authorization: `Bearer ${apiToken}` } : {})
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw await getApiError(response, fallback);
  return response.status === 204 ? undefined : response.json();
}

async function postAuth(endpoint: 'setup' | 'auth/login' | 'auth/register', input: unknown): Promise<{ user: AuthenticatedUser }> {
  const required = endpoint !== 'auth/login'
    ? ['businessName', 'fullName', 'email', 'password']
    : ['email', 'password'];
  const credentials = validateStringFields(input, required);
  let response = await fetchApiResponse(`/api/v1/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const fallback = endpoint === 'auth/login'
      ? 'Unable to sign in to the local workspace.'
      : endpoint === 'auth/register'
        ? 'Unable to create the local business account.'
        : 'Unable to set up the local workspace.';
    throw await getApiError(response, fallback);
  }
  let body = await response.json() as { status?: unknown; message?: unknown; token?: unknown; user?: unknown };
  if (response.status === 202 && endpoint !== 'auth/login') {
    if (body.status !== 'accepted' || typeof body.message !== 'string') {
      throw new Error('The local API returned an invalid account-creation response.');
    }

    response = await fetchApiResponse('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: credentials.email, password: credentials.password }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw await getApiError(response, 'Unable to sign in to the local workspace.');
    body = await response.json() as { status?: unknown; message?: unknown; token?: unknown; user?: unknown };
  }
  if (typeof body.token !== 'string' || !isAuthenticatedUser(body.user)) {
    throw new Error('The local API returned an invalid sign-in response.');
  }
  apiToken = body.token;
  activeBranchId = body.user.branchIds[0] ?? null;
  return { user: body.user };
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    show: false,
    backgroundColor: '#f5f7f4',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow = window;
  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
    apiToken = null;
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

ipcMain.handle('system:api-status', async (event) => {
  assertTrustedSender(event);
  try {
    const response = await fetch(`${API_BASE_URL}/health`, { signal: AbortSignal.timeout(2500) });
    const body: unknown = await response.json();
    return { reachable: response.ok, status: body };
  } catch {
    return { reachable: false, status: null };
  }
});

ipcMain.handle('auth:status', async (event) => {
  assertTrustedSender(event);
  const setupResponse = await fetchApiResponse('/api/v1/setup', { signal: AbortSignal.timeout(5000) });
  if (!setupResponse.ok) throw await getApiError(setupResponse, 'Unable to check local account setup.');
  const setup = await setupResponse.json() as { setupRequired?: unknown };
  if (typeof setup.setupRequired !== 'boolean') throw new Error('The local API returned an invalid setup status.');
  if (!apiToken) {
    activeBranchId = null;
    return { authenticated: false, setupRequired: setup.setupRequired };
  }

  const userResponse = await fetch(`${API_BASE_URL}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${apiToken}` },
    signal: AbortSignal.timeout(5000)
  });
  if (userResponse.status === 401) {
    apiToken = null;
    activeBranchId = null;
    return { authenticated: false, setupRequired: setup.setupRequired };
  }
  if (!userResponse.ok) throw await getApiError(userResponse, 'Unable to verify the local session.');
  const result = await userResponse.json() as { data?: unknown };
  if (!isAuthenticatedUser(result.data)) throw new Error('The local API returned an invalid user session.');
  activeBranchId = result.data.branchIds[0] ?? null;
  return { authenticated: true, setupRequired: setup.setupRequired, user: result.data };
});

ipcMain.handle('auth:setup', (event, input: unknown) => {
  assertTrustedSender(event);
  return postAuth('setup', input);
});

ipcMain.handle('auth:register', (event, input: unknown) => {
  assertTrustedSender(event);
  return postAuth('auth/register', input);
});

ipcMain.handle('auth:login', (event, input: unknown) => {
  assertTrustedSender(event);
  return postAuth('auth/login', input);
});

ipcMain.handle('identity:invitation-roles:list', (event) =>
  requestApi(event, '/api/v1/invitations/roles', 'GET', undefined, 'Unable to load invitation roles.')
);

ipcMain.handle('identity:invitation-branches:list', (event) =>
  requestApi(event, '/api/v1/invitations/branches', 'GET', undefined, 'Unable to load invitation branches.')
);

ipcMain.handle('admin:branches:list', event =>
  requestApi(event, '/api/v1/admin/branches', 'GET', undefined, 'Unable to load branches.'));

ipcMain.handle('admin:branches:create', (event, input: unknown) =>
  requestApi(event, '/api/v1/admin/branches', 'POST', input, 'Unable to create the branch.'));

ipcMain.handle('admin:branches:update', (event, branchId: unknown, input: unknown) => {
  if (typeof branchId !== 'string' || branchId.trim().length === 0) throw new Error('Select a valid branch.');
  return requestApi(event, `/api/v1/admin/branches/${encodeURIComponent(branchId)}`, 'PUT', input, 'Unable to update the branch.');
});

ipcMain.handle('admin:members:list', event =>
  requestApi(event, '/api/v1/admin/members', 'GET', undefined, 'Unable to load members.'));

ipcMain.handle('identity:invitations:list', (event) =>
  requestApi(event, '/api/v1/invitations', 'GET', undefined, 'Unable to load invitations.')
);

ipcMain.handle('identity:invitations:create', (event, input: unknown) => {
  const record = validateStringFields(input, ['email', 'roleId'], ['fullName']);
  if (record.fullName !== undefined && String(record.fullName).trim().length < 2) {
    throw new Error('Enter a valid full name.');
  }
  if (record.branchIds !== undefined && (
    !Array.isArray(record.branchIds) ||
    record.branchIds.some(branchId => typeof branchId !== 'string')
  )) throw new Error('Choose valid branch restrictions.');
  return requestApi(event, '/api/v1/invitations', 'POST', record, 'Unable to create the invitation.');
});

ipcMain.handle('identity:invitations:revoke', (event, invitationId: unknown) => {
  if (typeof invitationId !== 'string' || invitationId.trim() === '') throw new Error('Choose a valid invitation.');
  return requestApi(event, `/api/v1/invitations/${encodeURIComponent(invitationId)}`, 'DELETE', undefined, 'Unable to revoke the invitation.');
});

ipcMain.handle('identity:invitations:resend', (event, invitationId: unknown) => {
  if (typeof invitationId !== 'string' || invitationId.trim() === '') throw new Error('Choose a valid invitation.');
  return requestApi(event, `/api/v1/invitations/${encodeURIComponent(invitationId)}/resend`, 'POST', {}, 'Unable to resend the invitation.');
});

ipcMain.handle('identity:invitations:accept', async (event, input: unknown) => {
  assertTrustedSender(event);
  const record = validateStringFields(input, ['token'], ['password']);
  if (record.password !== undefined && String(record.password).length < 12) {
    throw new Error('Use a password with at least 12 characters.');
  }
  const result = await requestPublicApi('/api/v1/invitations/accept', record, 'Unable to accept the invitation.', true) as {
    data?: { token?: unknown; user?: unknown };
  };
  if (!result?.data || !isAuthenticatedUser(result.data.user)) {
    throw new Error('The local API returned an invalid invitation acceptance response.');
  }
  if (typeof result.data.token === 'string') {
    apiToken = result.data.token;
  }
  activeBranchId = result.data.user.branchIds[0] ?? null;
  return { user: result.data.user };
});

ipcMain.handle('identity:recovery:request', async (event, input: unknown) => {
  assertTrustedSender(event);
  const record = validateStringFields(input, ['email']);
  return requestPublicApi('/api/v1/auth/password-recovery/request', record, 'Unable to request password recovery.');
});

ipcMain.handle('identity:recovery:confirm', async (event, input: unknown) => {
  assertTrustedSender(event);
  const record = validateStringFields(input, ['token', 'password']);
  if (String(record.password).length < 12) throw new Error('Use a password with at least 12 characters.');
  const result = await requestPublicApi('/api/v1/auth/password-recovery/confirm', record, 'Unable to reset the password.');
  apiToken = null;
  activeBranchId = null;
  return result;
});

ipcMain.handle('auth:logout', async (event) => {
  const token = getBearerToken(event);
  if (!token) return;
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok && response.status !== 401) throw await getApiError(response, 'Unable to sign out.');
  apiToken = null;
  activeBranchId = null;
});

ipcMain.handle('auth:remembered', async (event) => {
  assertTrustedSender(event);
  if (!safeStorage.isEncryptionAvailable()) return null;
  try {
    const encrypted = await readFile(rememberedCredentialsFile());
    const serialized = safeStorage.decryptString(encrypted);
    const credentials = JSON.parse(serialized) as { email?: unknown; password?: unknown };
    if (typeof credentials.email !== 'string' || typeof credentials.password !== 'string') return null;
    return { email: credentials.email, password: credentials.password };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('The saved sign-in details could not be read.');
  }
});

ipcMain.handle('auth:remember', async (event, input: unknown) => {
  assertTrustedSender(event);
  const record = validateStringFields(input, ['email', 'password']);
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure password storage is unavailable on this device.');
  const encrypted = safeStorage.encryptString(JSON.stringify({
    email: String(record.email).trim(),
    password: String(record.password)
  }));
  await writeFile(rememberedCredentialsFile(), encrypted, { mode: 0o600 });
});

ipcMain.handle('auth:forget', async (event) => {
  assertTrustedSender(event);
  await unlink(rememberedCredentialsFile()).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  });
});

ipcMain.handle('products:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load the product catalogue.');
  const response = await fetch(`${API_BASE_URL}/api/v1/products`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load products from the local API.');
  return response.json();
});

ipcMain.handle('products:create', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to add products.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid product data.');
  const product = input as Record<string, unknown>;
  if (typeof product.name !== 'string' || typeof product.priceMinor !== 'number' || !Number.isSafeInteger(product.priceMinor)) {
    throw new Error('Enter a product name and a valid price.');
  }
  if (product.categoryName !== undefined && typeof product.categoryName !== 'string') {
    throw new Error('Enter a valid product category.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to create product. Check the product details and API status.');
  return response.json();
});

ipcMain.handle('products:update', async (event, productId: unknown, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to update products.');
  if (typeof productId !== 'string' || !productId.trim() || productId.length > 64) {
    throw new Error('Select a valid product.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid product update data.');
  const product = input as Record<string, unknown>;
  if (product.name !== undefined && typeof product.name !== 'string') throw new Error('Enter a valid product name.');
  if (product.sku !== undefined && product.sku !== null && typeof product.sku !== 'string') {
    throw new Error('Enter a valid product SKU.');
  }
  if (product.categoryName !== undefined && product.categoryName !== null && typeof product.categoryName !== 'string') {
    throw new Error('Enter a valid product category.');
  }
  if (product.priceMinor !== undefined && (typeof product.priceMinor !== 'number' || !Number.isSafeInteger(product.priceMinor))) {
    throw new Error('Enter a valid product price.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/products/${encodeURIComponent(productId.trim())}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to update product. Check the product details and API status.');
  return response.json();
});

ipcMain.handle('products:image:get', async (event, productId: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load product images.');
  if (typeof productId !== 'string' || !productId.trim() || productId.length > 64) throw new Error('Select a valid product.');
  const response = await fetch(`${API_BASE_URL}/api/v1/products/${encodeURIComponent(productId)}/image`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load the product image.');
  return response.json();
});

ipcMain.handle('products:image:set', async (event, productId: unknown, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to upload product images.');
  if (typeof productId !== 'string' || !productId.trim() || productId.length > 64) throw new Error('Select a valid product.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Select a valid product image.');
  const image = input as Record<string, unknown>;
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(String(image.contentType)) ||
    typeof image.dataBase64 !== 'string' ||
    image.dataBase64.length > 2_000_000
  ) {
    throw new Error('Choose a JPEG, PNG or WebP image smaller than 1.5 MB.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/products/${encodeURIComponent(productId)}/image`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to upload the product image.');
});

ipcMain.handle('products:image:remove', async (event, productId: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to remove product images.');
  if (typeof productId !== 'string' || !productId.trim() || productId.length > 64) throw new Error('Select a valid product.');
  const response = await fetch(`${API_BASE_URL}/api/v1/products/${encodeURIComponent(productId)}/image`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok && response.status !== 204) throw await getApiError(response, 'Unable to remove the product image.');
});

ipcMain.handle('catalogue:recognize-image', async (event, input: unknown): Promise<{ text: string }> => {
  assertTrustedSender(event);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Select a valid product list image.');
  const image = input as Record<string, unknown>;
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(String(image.contentType)) ||
    typeof image.dataBase64 !== 'string' ||
    image.dataBase64.length > 12_000_000
  ) {
    throw new Error('Choose a JPEG, PNG or WebP file smaller than 9 MB.');
  }
  const imageBytes = Buffer.from(image.dataBase64, 'base64');
  if (imageBytes.length === 0 || imageBytes.toString('base64') !== image.dataBase64 || imageBytes.length > 9_000_000) {
    throw new Error('The selected image is invalid or too large.');
  }
  const worker = await createWorker('eng', 1, {
    langPath: (require('@tesseract.js-data/eng') as { langPath: string }).langPath,
    gzip: true
  });
  try {
    const result = await worker.recognize(imageBytes);
    return { text: result.data.text };
  } finally {
    await worker.terminate();
  }
});

ipcMain.handle('parties:list', async (event, kind?: unknown, options?: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load customer and supplier records.');
  if (kind !== undefined && kind !== 'customer' && kind !== 'supplier') throw new Error('Invalid party type.');
  const queryParams = new URLSearchParams();
  if (kind) queryParams.set('kind', kind);
  if (options !== undefined) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Invalid party-list options.');
    const listOptions = options as Record<string, unknown>;
    if (
      !Number.isSafeInteger(listOptions.page) ||
      Number(listOptions.page) < 1 ||
      !Number.isSafeInteger(listOptions.pageSize) ||
      Number(listOptions.pageSize) < 1 ||
      Number(listOptions.pageSize) > 100 ||
      (listOptions.search !== undefined && typeof listOptions.search !== 'string') ||
      (listOptions.active !== undefined && typeof listOptions.active !== 'boolean')
    ) throw new Error('Enter valid supplier pagination and search filters.');
    queryParams.set('page', String(listOptions.page));
    queryParams.set('pageSize', String(listOptions.pageSize));
    if (typeof listOptions.search === 'string' && listOptions.search.trim()) queryParams.set('search', listOptions.search.trim());
    if (typeof listOptions.active === 'boolean') queryParams.set('active', String(listOptions.active));
  }
  const queryString = queryParams.toString();
  const query = queryString ? `?${queryString}` : '';
  const response = await fetch(`${API_BASE_URL}/api/v1/parties${query}`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load business contacts.');
  return response.json();
});

ipcMain.handle('parties:create', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to add customer and supplier records.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid party data.');
  const response = await fetch(`${API_BASE_URL}/api/v1/parties`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to create the record. Check the contact details.');
  return response.json();
});

ipcMain.handle('parties:update', async (event, partyId: unknown, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to update business contacts.');
  if (typeof partyId !== 'string' || partyId.trim().length === 0 || partyId.length > 64) {
    throw new Error('Select a valid customer or supplier.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid contact update data.');
  const update = input as Record<string, unknown>;
  const allowedFields = ['name', 'phone', 'email', 'address', 'notes', 'active', 'creditLimitMinor'];
  if (
    Object.keys(update).length === 0 ||
    Object.keys(update).some(field => !allowedFields.includes(field)) ||
    (update.name !== undefined && typeof update.name !== 'string') ||
    (update.phone !== undefined && typeof update.phone !== 'string') ||
    (update.email !== undefined && typeof update.email !== 'string') ||
    (update.address !== undefined && typeof update.address !== 'string') ||
    (update.notes !== undefined && typeof update.notes !== 'string') ||
    (update.active !== undefined && typeof update.active !== 'boolean') ||
    (update.creditLimitMinor !== undefined && (
      typeof update.creditLimitMinor !== 'number' ||
      !Number.isSafeInteger(update.creditLimitMinor) ||
      update.creditLimitMinor < 0 ||
      update.creditLimitMinor > 2_000_000_000
    ))
  ) {
    throw new Error('Enter valid customer or supplier details.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/parties/${encodeURIComponent(partyId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to update the customer or supplier.');
  return response.json();
});

ipcMain.handle('customers:repay', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to record a customer repayment.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid customer repayment data.');
  const repayment = input as Record<string, unknown>;
  if (
    typeof repayment.customerId !== 'string' ||
    repayment.customerId.trim().length === 0 ||
    repayment.customerId.length > 64 ||
    typeof repayment.amountMinor !== 'number' ||
    !Number.isSafeInteger(repayment.amountMinor) ||
    repayment.amountMinor < 1 ||
    repayment.amountMinor > 2_000_000_000 ||
    (repayment.tender !== 'cash' && repayment.tender !== 'bank') ||
    (repayment.reference !== undefined && (
      typeof repayment.reference !== 'string' || repayment.reference.trim().length > 160
    )) ||
    typeof repayment.idempotencyKey !== 'string' ||
    repayment.idempotencyKey.trim().length < 8 ||
    repayment.idempotencyKey.length > 128
  ) {
    throw new Error('Enter a valid amount, payment method, and customer repayment reference.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/customers/repayments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to record this customer repayment.');
  return response.json();
});

ipcMain.handle('customers:payment-prompt', async (event, input: unknown) => {
  if (!getBearerToken(event)) throw new Error('Sign in to prepare a customer payment reminder.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid payment reminder data.');
  const reminder = input as Record<string, unknown>;
  if (
    typeof reminder.customerName !== 'string' ||
    reminder.customerName.trim().length === 0 ||
    reminder.customerName.trim().length > 160 ||
    typeof reminder.amountMinor !== 'number' ||
    !Number.isSafeInteger(reminder.amountMinor) ||
    reminder.amountMinor < 1 ||
    reminder.amountMinor > 2_000_000_000 ||
    (reminder.phone !== undefined && typeof reminder.phone !== 'string') ||
    (reminder.email !== undefined && typeof reminder.email !== 'string')
  ) {
    throw new Error('Enter a customer name, valid balance, and contact details.');
  }

  const amount = (reminder.amountMinor / 100).toFixed(2);
  const message = `Hello ${reminder.customerName.trim()}, our records show an outstanding balance of KES ${amount}. Please contact us to arrange payment. Thank you.`;
  let channel: 'whatsapp' | 'email';
  let target: string;

  if (typeof reminder.phone === 'string' && reminder.phone.trim()) {
    let phone = reminder.phone.replace(/\D/g, '');
    if (!reminder.phone.trim().startsWith('+')) {
      if (phone.startsWith('00')) {
        phone = phone.slice(2);
      } else if (phone.startsWith('0') && phone.length === 10) {
        phone = `254${phone.slice(1)}`;
      } else if (phone.length === 9) {
        phone = `254${phone}`;
      }
    }
    if (!/^\d{7,15}$/.test(phone)) {
      throw new Error('Enter the customer phone number with a country code to prepare a WhatsApp reminder.');
    }
    const url = new URL(`https://wa.me/${phone}`);
    url.searchParams.set('text', message);
    target = url.toString();
    channel = 'whatsapp';
  } else if (
    typeof reminder.email === 'string' &&
    reminder.email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reminder.email)
  ) {
    target = `mailto:${encodeURIComponent(reminder.email)}?subject=${encodeURIComponent('Payment reminder')}&body=${encodeURIComponent(message)}`;
    channel = 'email';
  } else {
    throw new Error('Add a valid customer phone number or email address before preparing a reminder.');
  }

  await shell.openExternal(target);
  return { channel };
});

ipcMain.handle('inventory:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load branch inventory.');
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load branch inventory.');
  return response.json();
});

ipcMain.handle('inventory:movements', async (event, productId?: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load stock movement history.');
  if (productId !== undefined && (typeof productId !== 'string' || productId.trim().length === 0)) {
    throw new Error('Select a valid product.');
  }
  const query = productId ? `?productId=${encodeURIComponent(productId)}` : '';
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/movements${query}`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load stock movement history.');
  return response.json();
});

ipcMain.handle('inventory:adjust', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to adjust stock.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid stock adjustment data.');
  const adjustment = input as Record<string, unknown>;
  if (
    typeof adjustment.productId !== 'string' ||
    typeof adjustment.quantityDelta !== 'number' ||
    !Number.isSafeInteger(adjustment.quantityDelta) ||
    adjustment.quantityDelta === 0 ||
    typeof adjustment.reason !== 'string' ||
    typeof adjustment.idempotencyKey !== 'string'
  ) {
    throw new Error('Enter a product, a non-zero whole quantity, a reason, and a request key.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/adjustments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to adjust branch stock.');
  return response.json();
});

ipcMain.handle('inventory:low-stock:list', async (event) =>
  requestApi(event, '/api/v1/inventory/low-stock', 'GET', undefined, 'Unable to load low-stock products.'));

ipcMain.handle('inventory:low-stock:set', async (event, productId: unknown, input: unknown) => {
  if (typeof productId !== 'string' || productId.trim().length === 0) throw new Error('Select a valid product.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid low-stock threshold.');
  const threshold = (input as Record<string, unknown>).threshold;
  if (threshold !== null && (typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold < 0)) {
    throw new Error('Threshold must be a non-negative whole quantity or null.');
  }
  return requestApi(
    event,
    `/api/v1/inventory/${encodeURIComponent(productId)}/low-stock-threshold`,
    'PUT',
    { threshold },
    'Unable to set the low-stock threshold.'
  );
});

ipcMain.handle('inventory:counts:list', async (event) =>
  requestApi(event, '/api/v1/inventory/counts', 'GET', undefined, 'Unable to load inventory counts.'));

ipcMain.handle('inventory:counts:start', async (event, input: unknown) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid inventory-count request.');
  const request = input as Record<string, unknown>;
  if (typeof request.idempotencyKey !== 'string' || request.idempotencyKey.length < 8) {
    throw new Error('A valid inventory-count request key is required.');
  }
  return requestApi(
    event,
    '/api/v1/inventory/counts',
    'POST',
    { idempotencyKey: request.idempotencyKey },
    'Unable to start the inventory count.'
  );
});

ipcMain.handle('inventory:counts:line', async (event, countId: unknown, productId: unknown, input: unknown) => {
  if (typeof countId !== 'string' || typeof productId !== 'string') throw new Error('Select a valid count and product.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid count quantity.');
  const countedOnHand = (input as Record<string, unknown>).countedOnHand;
  if (typeof countedOnHand !== 'number' || !Number.isSafeInteger(countedOnHand) || countedOnHand < 0) {
    throw new Error('Enter a non-negative whole counted quantity.');
  }
  return requestApi(
    event,
    `/api/v1/inventory/counts/${encodeURIComponent(countId)}/lines/${encodeURIComponent(productId)}`,
    'PUT',
    { countedOnHand },
    'Unable to save the counted quantity.'
  );
});

for (const action of ['submit', 'approve', 'reconcile', 'cancel', 'reverse'] as const) {
  ipcMain.handle(`inventory:counts:${action}`, async (event, countId: unknown) => {
    if (typeof countId !== 'string' || countId.trim().length === 0) throw new Error('Select a valid inventory count.');
    return requestApi(
      event,
      `/api/v1/inventory/counts/${encodeURIComponent(countId)}/${action}`,
      'POST',
      {},
      `Unable to ${action} the inventory count.`
    );
  });
}

ipcMain.handle('inventory:units:list', async (event, productId: unknown) => {
  if (typeof productId !== 'string' || productId.trim().length === 0) throw new Error('Select a valid product.');
  return requestApi(
    event,
    `/api/v1/inventory/${encodeURIComponent(productId)}/units`,
    'GET',
    undefined,
    'Unable to load product units.'
  );
});

ipcMain.handle('inventory:units:set', async (event, productId: unknown, input: unknown) => {
  if (typeof productId !== 'string' || productId.trim().length === 0) throw new Error('Select a valid product.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid product unit.');
  const unit = input as Record<string, unknown>;
  if (typeof unit.unitOfMeasure !== 'string' || typeof unit.baseUnitsPerUnit !== 'number' ||
    !Number.isSafeInteger(unit.baseUnitsPerUnit) || unit.baseUnitsPerUnit < 1) {
    throw new Error('Enter a unit name and a positive whole conversion ratio.');
  }
  return requestApi(
    event,
    `/api/v1/inventory/${encodeURIComponent(productId)}/units`,
    'PUT',
    unit,
    'Unable to save the product unit.'
  );
});

ipcMain.handle('inventory:transfers:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load stock transfers.');
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/transfers`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load stock transfers.');
  return response.json();
});

ipcMain.handle('inventory:transfers:create', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to dispatch stock.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid stock transfer data.');
  const transfer = input as Record<string, unknown>;
  if (
    typeof transfer.destinationBranchId !== 'string' ||
    typeof transfer.idempotencyKey !== 'string' ||
    !Array.isArray(transfer.lines) ||
    transfer.lines.length === 0 ||
    transfer.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity <= 0;
    })
  ) {
    throw new Error('Choose a destination branch and enter products with whole-unit quantities.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/transfers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to dispatch this stock transfer.');
  return response.json();
});

ipcMain.handle('inventory:transfers:receive', async (event, transferId: unknown, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to receive transferred stock.');
  if (typeof transferId !== 'string' || !transferId.trim()) throw new Error('Select a valid stock transfer.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid transfer receipt data.');
  const receipt = input as Record<string, unknown>;
  if (
    typeof receipt.idempotencyKey !== 'string' ||
    (receipt.rejectionReason !== undefined && typeof receipt.rejectionReason !== 'string') ||
    !Array.isArray(receipt.lines) ||
    receipt.lines.length === 0 ||
    receipt.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        typeof item.acceptedQuantity !== 'number' ||
        !Number.isSafeInteger(item.acceptedQuantity) ||
        item.acceptedQuantity < 0 ||
        typeof item.rejectedQuantity !== 'number' ||
        !Number.isSafeInteger(item.rejectedQuantity) ||
        item.rejectedQuantity < 0 ||
        item.acceptedQuantity + item.rejectedQuantity === 0;
    })
  ) {
    throw new Error('Enter accepted or rejected whole-unit quantities for this transfer.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/transfers/${encodeURIComponent(transferId.trim())}/receive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to receive this stock transfer.');
  return response.json();
});

ipcMain.handle('inventory:transfers:action', async (event, transferId: unknown, action: unknown, reason?: unknown) => {
  if (typeof transferId !== 'string' || !transferId.trim()) throw new Error('Select a valid stock transfer.');
  if (!['submit', 'approve', 'dispatch', 'cancel'].includes(String(action))) throw new Error('Select a valid transfer action.');
  if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 240)) {
    throw new Error('Enter a cancellation reason between 3 and 240 characters.');
  }
  const transferAction = action as 'submit' | 'approve' | 'dispatch' | 'cancel';
  return requestApi(
    event,
    `/api/v1/inventory/transfers/${encodeURIComponent(transferId.trim())}/${transferAction}`,
    'POST',
    transferAction === 'cancel' ? { reason } : {},
    `Unable to ${transferAction} this stock transfer.`
  );
});

ipcMain.handle('inventory:receivings', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load receiving history.');
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/receivings`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load receiving history.');
  return response.json();
});

ipcMain.handle('inventory:receive', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to record supplier goods.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid receiving document data.');
  const receiving = input as Record<string, unknown>;
  if (
    typeof receiving.supplierId !== 'string' ||
    (receiving.purchaseOrderId !== undefined && typeof receiving.purchaseOrderId !== 'string') ||
    typeof receiving.documentNumber !== 'string' ||
    (receiving.currency !== undefined && (typeof receiving.currency !== 'string' || receiving.currency.trim().length !== 3)) ||
    typeof receiving.idempotencyKey !== 'string' ||
    !Array.isArray(receiving.lines) ||
    receiving.lines.length === 0 ||
    receiving.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity <= 0 ||
        typeof item.unitCostMinor !== 'number' ||
        !Number.isSafeInteger(item.unitCostMinor) ||
        item.unitCostMinor < 0;
    })
  ) {
    throw new Error('Select a supplier and enter a document number, quantities, and valid unit costs.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/inventory/receivings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to record supplier goods.');
  return response.json();
});

ipcMain.handle('purchasing:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load purchase orders.');
  const response = await fetch(`${API_BASE_URL}/api/v1/purchase-orders`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load purchase orders.');
  return response.json();
});

ipcMain.handle('purchasing:create', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to create a purchase order.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid purchase order data.');
  const order = input as Record<string, unknown>;
  if (
    typeof order.supplierId !== 'string' ||
    (order.currency !== undefined && (typeof order.currency !== 'string' || order.currency.trim().length !== 3)) ||
    typeof order.idempotencyKey !== 'string' ||
    order.idempotencyKey.trim().length < 8 ||
    order.idempotencyKey.length > 128 ||
    !Array.isArray(order.lines) ||
    order.lines.length === 0 ||
    order.lines.length > 100 ||
    order.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        typeof item.unitCostMinor !== 'number' ||
        !Number.isSafeInteger(item.unitCostMinor) ||
        item.unitCostMinor < 0;
    }) ||
    new Set(order.lines.map(line => (line as Record<string, unknown>).productId)).size !== order.lines.length
  ) {
    throw new Error('Choose a supplier and enter unique products with valid whole quantities and unit costs.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/purchase-orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to create the purchase order.');
  return response.json();
});

ipcMain.handle('purchasing:approve', async (event, purchaseOrderId: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to approve a purchase order.');
  if (typeof purchaseOrderId !== 'string' || !purchaseOrderId.trim()) throw new Error('Select a valid purchase order.');
  const response = await fetch(`${API_BASE_URL}/api/v1/purchase-orders/${encodeURIComponent(purchaseOrderId)}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to approve the purchase order.');
  return response.json();
});

ipcMain.handle('purchasing:over-receipt:approve', async (event, purchaseOrderId: unknown, input: unknown) => {
  if (typeof purchaseOrderId !== 'string' || !purchaseOrderId.trim()) throw new Error('Select a valid purchase order.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid over-receipt approval data.');
  const approval = input as Record<string, unknown>;
  if (
    typeof approval.reason !== 'string' ||
    approval.reason.trim().length < 3 ||
    approval.reason.trim().length > 240 ||
    typeof approval.idempotencyKey !== 'string' ||
    !Array.isArray(approval.lines) ||
    approval.lines.length === 0 ||
    approval.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        typeof item.additionalQuantity !== 'number' ||
        !Number.isFinite(item.additionalQuantity) ||
        item.additionalQuantity <= 0;
    })
  ) throw new Error('Provide a reason and valid additional quantities for the selected order lines.');
  return requestApi(
    event,
    `/api/v1/purchase-orders/${encodeURIComponent(purchaseOrderId.trim())}/over-receipt-approval`,
    'POST',
    input,
    'Unable to approve additional receiving quantities.'
  );
});

ipcMain.handle('supplier-returns:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load supplier returns.');
  const response = await fetch(`${API_BASE_URL}/api/v1/supplier-returns`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load supplier returns.');
  return response.json();
});

ipcMain.handle('supplier-returns:create', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to return supplier goods.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid supplier return data.');
  const supplierReturn = input as Record<string, unknown>;
  if (
    typeof supplierReturn.receivingId !== 'string' ||
    typeof supplierReturn.reason !== 'string' ||
    supplierReturn.reason.trim().length < 3 ||
    supplierReturn.reason.trim().length > 240 ||
    typeof supplierReturn.idempotencyKey !== 'string' ||
    !Array.isArray(supplierReturn.lines) ||
    supplierReturn.lines.length === 0 ||
    supplierReturn.lines.length > 100 ||
    supplierReturn.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1;
    }) ||
    new Set(supplierReturn.lines.map(line => (line as Record<string, unknown>).productId)).size !== supplierReturn.lines.length
  ) {
    throw new Error('Choose an original receiving document, provide a reason, and enter unique product quantities.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/supplier-returns`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to record the supplier return.');
  return response.json();
});

ipcMain.handle('supplier-returns:approve', async (event, supplierReturnId: unknown) => {
  if (typeof supplierReturnId !== 'string' || !supplierReturnId.trim()) throw new Error('Select a valid supplier return.');
  return requestApi(
    event,
    `/api/v1/supplier-returns/${encodeURIComponent(supplierReturnId.trim())}/approve`,
    'POST',
    {},
    'Unable to approve the supplier return.'
  );
});

ipcMain.handle('supplier-returns:settlements:list', async (event, supplierReturnId: unknown) => {
  if (typeof supplierReturnId !== 'string' || !supplierReturnId.trim()) throw new Error('Select a valid supplier return.');
  return requestApi(
    event,
    `/api/v1/supplier-returns/${encodeURIComponent(supplierReturnId.trim())}/settlements?page=1&pageSize=50`,
    'GET',
    undefined,
    'Unable to load supplier-return settlement history.'
  );
});

ipcMain.handle('supplier-returns:settlements:create', async (event, supplierReturnId: unknown, input: unknown) => {
  if (typeof supplierReturnId !== 'string' || !supplierReturnId.trim()) throw new Error('Select a valid supplier return.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid settlement data.');
  const settlement = input as Record<string, unknown>;
  if (
    typeof settlement.method !== 'string' ||
    !['supplier_credit', 'cash', 'bank', 'mpesa', 'card'].includes(settlement.method) ||
    typeof settlement.amountMinor !== 'number' ||
    !Number.isSafeInteger(settlement.amountMinor) ||
    settlement.amountMinor < 1 ||
    typeof settlement.idempotencyKey !== 'string'
  ) throw new Error('Enter a valid settlement method, amount, and idempotency key.');
  return requestApi(
    event,
    `/api/v1/supplier-returns/${encodeURIComponent(supplierReturnId.trim())}/settlements`,
    'POST',
    input,
    'Unable to record the supplier-return settlement.'
  );
});

ipcMain.handle('supplier-returns:settlements:reverse', async (event, settlementId: unknown, input: unknown) => {
  if (typeof settlementId !== 'string' || !settlementId.trim()) throw new Error('Select a valid settlement.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid reversal data.');
  const reversal = input as Record<string, unknown>;
  if (typeof reversal.reason !== 'string' || reversal.reason.trim().length < 3 || typeof reversal.idempotencyKey !== 'string') {
    throw new Error('Provide a reversal reason and idempotency key.');
  }
  return requestApi(
    event,
    `/api/v1/supplier-returns/settlements/${encodeURIComponent(settlementId.trim())}/reverse`,
    'POST',
    input,
    'Unable to reverse the supplier-return settlement.'
  );
});

ipcMain.handle('suppliers:purchases', async (event, supplierId: unknown, page: unknown, pageSize: unknown) => {
  if (typeof supplierId !== 'string' || !supplierId.trim()) throw new Error('Select a valid supplier.');
  const safePage = Number.isSafeInteger(page) && Number(page) > 0 ? Number(page) : 1;
  const safePageSize = Number.isSafeInteger(pageSize) && Number(pageSize) > 0 && Number(pageSize) <= 100 ? Number(pageSize) : 25;
  return requestApi(
    event,
    `/api/v1/suppliers/${encodeURIComponent(supplierId.trim())}/purchases?page=${safePage}&pageSize=${safePageSize}`,
    'GET',
    undefined,
    'Unable to load supplier purchase history.'
  );
});

ipcMain.handle('suppliers:statement', async (event, supplierId: unknown, page: unknown, pageSize: unknown) => {
  if (typeof supplierId !== 'string' || !supplierId.trim()) throw new Error('Select a valid supplier.');
  const safePage = Number.isSafeInteger(page) && Number(page) > 0 ? Number(page) : 1;
  const safePageSize = Number.isSafeInteger(pageSize) && Number(pageSize) > 0 && Number(pageSize) <= 100 ? Number(pageSize) : 25;
  return requestApi(
    event,
    `/api/v1/suppliers/${encodeURIComponent(supplierId.trim())}/statement?page=${safePage}&pageSize=${safePageSize}`,
    'GET',
    undefined,
    'Unable to load the supplier account statement.'
  );
});

ipcMain.handle('suppliers:payable-settlements:list', async (event, supplierId: unknown) => {
  if (typeof supplierId !== 'string' || !supplierId.trim()) throw new Error('Select a valid supplier.');
  return requestApi(
    event,
    `/api/v1/suppliers/${encodeURIComponent(supplierId.trim())}/payable-settlements`,
    'GET',
    undefined,
    'Unable to load supplier settlement history.'
  );
});

ipcMain.handle('suppliers:payable-settlements:create', async (event, input: unknown) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid settlement data.');
  const settlement = input as Record<string, unknown>;
  if (
    typeof settlement.supplierId !== 'string' ||
    typeof settlement.method !== 'string' ||
    !['cash', 'bank', 'mpesa', 'card', 'supplier_credit'].includes(settlement.method) ||
    typeof settlement.amountMinor !== 'number' ||
    !Number.isSafeInteger(settlement.amountMinor) ||
    settlement.amountMinor < 1 ||
    typeof settlement.idempotencyKey !== 'string'
  ) throw new Error('Enter a valid supplier, settlement method, amount, and idempotency key.');
  return requestApi(event, '/api/v1/suppliers/payable-settlements', 'POST', input, 'Unable to record supplier payment.');
});

ipcMain.handle('suppliers:payable-settlements:reverse', async (event, settlementId: unknown, input: unknown) => {
  if (typeof settlementId !== 'string' || !settlementId.trim()) throw new Error('Select a valid settlement.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid reversal data.');
  const reversal = input as Record<string, unknown>;
  if (typeof reversal.reason !== 'string' || reversal.reason.trim().length < 3 || typeof reversal.idempotencyKey !== 'string') {
    throw new Error('Provide a reversal reason and idempotency key.');
  }
  return requestApi(
    event,
    `/api/v1/suppliers/payable-settlements/${encodeURIComponent(settlementId.trim())}/reverse`,
    'POST',
    input,
    'Unable to reverse the supplier settlement.'
  );
});

ipcMain.handle('suppliers:products:list', async (event, supplierId: unknown) => {
  if (typeof supplierId !== 'string' || !supplierId.trim()) throw new Error('Select a valid supplier.');
  return requestApi(event, `/api/v1/suppliers/${encodeURIComponent(supplierId.trim())}/products`, 'GET', undefined, 'Unable to load supplier products.');
});

ipcMain.handle('suppliers:products:link', async (event, supplierId: unknown, productId: unknown, input: unknown) => {
  if (typeof supplierId !== 'string' || !supplierId.trim() || typeof productId !== 'string' || !productId.trim()) {
    throw new Error('Select a valid supplier and product.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid supplier-product relationship.');
  return requestApi(
    event,
    `/api/v1/suppliers/${encodeURIComponent(supplierId.trim())}/products/${encodeURIComponent(productId.trim())}`,
    'PUT',
    input,
    'Unable to save the supplier-product relationship.'
  );
});

ipcMain.handle('tax:policy', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load tax settings.');
  const response = await fetch(`${API_BASE_URL}/api/v1/tax/policy`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load the business tax policy.');
  return response.json();
});

ipcMain.handle('tax:configure', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to configure tax settings.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid tax policy data.');
  const policy = input as Record<string, unknown>;
  if (
    typeof policy.name !== 'string' ||
    policy.name.trim().length < 2 ||
    policy.name.trim().length > 80 ||
    typeof policy.rateBps !== 'number' ||
    !Number.isSafeInteger(policy.rateBps) ||
    policy.rateBps < 0 ||
    policy.rateBps > 10000 ||
    typeof policy.priceIncludesTax !== 'boolean'
  ) {
    throw new Error('Enter a policy name, a rate from 0% to 100%, and choose whether prices include tax.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/tax/policy`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to save the business tax policy.');
  return response.json();
});

ipcMain.handle('tax:clear', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to remove the tax policy.');
  const response = await fetch(`${API_BASE_URL}/api/v1/tax/policy`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok && response.status !== 204) throw await getApiError(response, 'Unable to remove the business tax policy.');
});

ipcMain.handle('registers:current', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load the branch register.');
  const response = await fetch(`${API_BASE_URL}/api/v1/registers/current`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load the branch register.');
  return response.json();
});

ipcMain.handle('registers:open', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to open a branch register.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid register opening data.');
  const opening = input as Record<string, unknown>;
  if (typeof opening.openingFloatMinor !== 'number' || !Number.isSafeInteger(opening.openingFloatMinor) ||
    opening.openingFloatMinor < 0 || opening.openingFloatMinor > 2_000_000_000) {
    throw new Error('Enter a valid opening cash amount.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/registers/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to open the branch register.');
  return response.json();
});

ipcMain.handle('registers:close', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to close the branch register.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid register closing data.');
  const closing = input as Record<string, unknown>;
  if (typeof closing.countedCashMinor !== 'number' || !Number.isSafeInteger(closing.countedCashMinor) ||
    closing.countedCashMinor < 0 || closing.countedCashMinor > 2_000_000_000) {
    throw new Error('Enter a valid counted cash amount.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/registers/close`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to close the branch register.');
  return response.json();
});

ipcMain.handle('sales:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load sales history.');
  const response = await fetch(`${API_BASE_URL}/api/v1/sales`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load branch sales.');
  return response.json();
});

ipcMain.handle('sales:holds:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load held sales.');
  const response = await fetch(`${API_BASE_URL}/api/v1/sales/holds`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load branch held sales.');
  return response.json();
});

ipcMain.handle('sales:hold', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to hold this sale.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid held sale data.');
  const hold = input as Record<string, unknown>;
  if (
    typeof hold.idempotencyKey !== 'string' ||
    hold.idempotencyKey.trim().length < 8 ||
    hold.idempotencyKey.trim().length > 128 ||
    (hold.label !== undefined && (typeof hold.label !== 'string' || hold.label.trim().length > 120)) ||
    (hold.customerId !== undefined && typeof hold.customerId !== 'string') ||
    !Array.isArray(hold.lines) ||
    hold.lines.length === 0 ||
    hold.lines.length > 100 ||
    hold.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        item.productId.trim().length === 0 ||
        item.productId.trim().length > 64 ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 1_000_000;
    }) ||
    new Set((hold.lines as Array<{ productId: string }>).map(line => line.productId.trim())).size !== hold.lines.length
  ) {
    throw new Error('Select unique products and valid quantities before holding this sale.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/sales/holds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to hold this sale.');
  return response.json();
});

ipcMain.handle('sales:hold:cancel', async (event, heldSaleId: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to cancel a held sale.');
  if (typeof heldSaleId !== 'string' || heldSaleId.trim().length === 0 || heldSaleId.trim().length > 64) {
    throw new Error('Select a valid held sale.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/sales/holds/${encodeURIComponent(heldSaleId.trim())}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to cancel this held sale.');
  return response.json();
});

ipcMain.handle('sales:refunds:list', async (event) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load sale refunds.');
  const response = await fetch(`${API_BASE_URL}/api/v1/sale-refunds`, {
    headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to load branch sale refunds.');
  return response.json();
});

ipcMain.handle('reports:financial-summary', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load reports.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid report range.');
  const range = input as Record<string, unknown>;
  if (typeof range.from !== 'string' || typeof range.to !== 'string') throw new Error('Select a valid report range.');
  if (range.branchId !== undefined && (typeof range.branchId !== 'string' || !range.branchId.trim() || range.branchId.length > 64)) {
    throw new Error('Select a valid report branch.');
  }
  const response = await fetch(
    `${API_BASE_URL}/api/v1/reports/financial-summary?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`,
    {
      headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders(typeof range.branchId === 'string' ? range.branchId : undefined) },
      signal: AbortSignal.timeout(10000)
    }
  );
  if (!response.ok) throw await getApiError(response, 'Unable to load the financial summary.');
  return response.json();
});

ipcMain.handle('reports:analytics', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load product and sales analytics.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid analytics filters.');
  const filters = input as Record<string, unknown>;
  if (
    typeof filters.from !== 'string' ||
    typeof filters.to !== 'string' ||
    !['day', 'week', 'month', 'year'].includes(String(filters.granularity)) ||
    (filters.search !== undefined && typeof filters.search !== 'string') ||
    (filters.categoryName !== undefined && typeof filters.categoryName !== 'string') ||
    (filters.branchId !== undefined && (typeof filters.branchId !== 'string' || !filters.branchId.trim() || filters.branchId.length > 64))
  ) {
    throw new Error('Choose a valid date range, grouping and branch.');
  }
  const query = new URLSearchParams({
    from: filters.from,
    to: filters.to,
    granularity: String(filters.granularity)
  });
  if (typeof filters.search === 'string' && filters.search.trim()) query.set('search', filters.search.trim());
  if (typeof filters.categoryName === 'string' && filters.categoryName.trim()) query.set('category', filters.categoryName.trim());
  const branchId = typeof filters.branchId === 'string' ? filters.branchId.trim() : undefined;
  const response = await fetch(
    `${API_BASE_URL}/api/v1/reports/analytics?${query.toString()}`,
    {
      headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders(branchId) },
      signal: AbortSignal.timeout(20000)
    }
  );
  if (!response.ok) throw await getApiError(response, 'Unable to load product and sales analytics.');
  return response.json();
});

ipcMain.handle('reports:audit-logs', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to load audit logs.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid audit-log range.');
  const range = input as Record<string, unknown>;
  if (typeof range.from !== 'string' || typeof range.to !== 'string') throw new Error('Select a valid audit-log range.');
  if (range.branchId !== undefined && (typeof range.branchId !== 'string' || !range.branchId.trim() || range.branchId.length > 64)) {
    throw new Error('Select a valid audit-log branch.');
  }
  const limit = typeof range.limit === 'number' && Number.isSafeInteger(range.limit) && range.limit > 0 && range.limit <= 500
    ? range.limit
    : 100;
  const response = await fetch(
    `${API_BASE_URL}/api/v1/reports/audit-logs?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}&limit=${limit}`,
    {
      headers: { Authorization: `Bearer ${token}`, ...getBranchHeaders(typeof range.branchId === 'string' ? range.branchId : undefined) },
      signal: AbortSignal.timeout(10000)
    }
  );
  if (!response.ok) throw await getApiError(response, 'Unable to load audit logs.');
  return response.json();
});

ipcMain.handle('workspace-drafts:get', async (event, key: unknown) => {
  if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,119}$/.test(key)) {
    throw new Error('Invalid workspace draft key.');
  }
  return requestApi(
    event, `/api/v1/workspace-drafts/${encodeURIComponent(key)}`, 'GET', undefined,
    'Unable to recover this saved draft.'
  );
});

ipcMain.handle('workspace-drafts:save', async (event, key: unknown, input: unknown) => {
  if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,119}$/.test(key)) {
    throw new Error('Invalid workspace draft key.');
  }
  return requestApi(
    event, `/api/v1/workspace-drafts/${encodeURIComponent(key)}`, 'PUT', input,
    'Unable to save this draft.'
  );
});

ipcMain.handle('workspace-drafts:delete', async (event, key: unknown, input: unknown) => {
  if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,119}$/.test(key)) {
    throw new Error('Invalid workspace draft key.');
  }
  return requestApi(
    event, `/api/v1/workspace-drafts/${encodeURIComponent(key)}`, 'DELETE', input,
    'Unable to clear this saved draft.'
  );
});

ipcMain.handle('sales:refund', async (event, saleId: unknown, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to refund a sale.');
  if (typeof saleId !== 'string' || saleId.trim().length === 0 || saleId.trim().length > 64) {
    throw new Error('Select a valid original sale.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid sale refund data.');
  const refund = input as Record<string, unknown>;
  if (
    typeof refund.reason !== 'string' ||
    refund.reason.trim().length < 3 ||
    refund.reason.trim().length > 240 ||
    typeof refund.idempotencyKey !== 'string' ||
    refund.idempotencyKey.trim().length < 8 ||
    refund.idempotencyKey.trim().length > 128 ||
    !Array.isArray(refund.lines) ||
    refund.lines.length === 0 ||
    refund.lines.length > 100 ||
    refund.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        item.productId.trim().length === 0 ||
        item.productId.trim().length > 64 ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 1_000_000;
    }) ||
    new Set((refund.lines as Array<{ productId: string }>).map(line => line.productId.trim())).size !== refund.lines.length
  ) {
    throw new Error('Enter a reason and valid, unique product quantities for this refund.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/sales/${encodeURIComponent(saleId.trim())}/refunds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to refund this sale.');
  return response.json();
});

ipcMain.handle('sales:checkout', async (event, input: unknown) => {
  const token = getBearerToken(event);
  if (!token) throw new Error('Sign in to complete a sale.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid sale data.');
  const checkout = input as Record<string, unknown>;
  if (
    typeof checkout.submissionKey !== 'string' ||
    checkout.submissionKey.trim().length < 8 ||
    checkout.submissionKey.trim().length > 128 ||
    (checkout.holdId !== undefined && (typeof checkout.holdId !== 'string' || checkout.holdId.trim().length === 0 || checkout.holdId.trim().length > 64)) ||
    !Array.isArray(checkout.lines) ||
    checkout.lines.length === 0 ||
    checkout.lines.length > 100 ||
    checkout.lines.some(line => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return true;
      const item = line as Record<string, unknown>;
      return typeof item.productId !== 'string' ||
        item.productId.trim().length === 0 ||
        typeof item.quantity !== 'number' ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 1_000_000;
    }) ||
    new Set((checkout.lines as Array<{ productId: string }>).map(line => line.productId)).size !== checkout.lines.length ||
    (checkout.customerId !== undefined && typeof checkout.customerId !== 'string') ||
    (checkout.cashTenderedMinor !== undefined && (
      typeof checkout.cashTenderedMinor !== 'number' ||
      !Number.isSafeInteger(checkout.cashTenderedMinor) ||
      checkout.cashTenderedMinor < 0 ||
      checkout.cashTenderedMinor > 2_000_000_000
    )) ||
    (checkout.payments !== undefined && (
      !Array.isArray(checkout.payments) ||
      checkout.payments.length === 0 ||
      checkout.payments.length > 10 ||
      checkout.payments.some(payment => {
        if (!payment || typeof payment !== 'object' || Array.isArray(payment)) return true;
        const allocation = payment as Record<string, unknown>;
        return !['cash', 'mpesa', 'card', 'bank', 'credit'].includes(String(allocation.tender)) ||
          typeof allocation.amountMinor !== 'number' ||
          !Number.isSafeInteger(allocation.amountMinor) ||
          allocation.amountMinor < 0 ||
          allocation.amountMinor > 2_000_000_000;
      })
    )) ||
    (checkout.cashTenderedMinor === undefined && checkout.payments === undefined)
  ) {
    throw new Error('Select unique products, valid quantities, and a valid cash amount or payment allocation before checkout.');
  }
  const response = await fetch(`${API_BASE_URL}/api/v1/sales`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...getBranchHeaders() },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw await getApiError(response, 'Unable to complete this sale.');
  return response.json();
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
