export interface RestoreTargetIdentity {
  database: string;
  role: string;
  isSuperuser: boolean;
  databaseOwned: boolean;
  schemaOwned: boolean;
  schemaCanCreate: boolean;
  objectCount: number;
}

export function validateRestoreAuthorization(
  targetDatabase: string,
  sourceDatabase: string,
  authorizedDatabase: string | undefined
): void {
  if (!authorizedDatabase) {
    throw new Error('POSTGRES_RESTORE_AUTHORIZED_DATABASE is required to authorize the restore target.');
  }
  if (targetDatabase !== authorizedDatabase) {
    throw new Error('Restore refused: POSTGRES_RESTORE_URL does not target the explicitly authorized restore database.');
  }
  if (targetDatabase === sourceDatabase) {
    throw new Error('Restore refused: the target database name matches the backup source.');
  }
}

export function validateRestoreTargetIdentity(identity: RestoreTargetIdentity): void {
  if (identity.isSuperuser) {
    throw new Error('POSTGRES_RESTORE_URL must use a non-superuser database/schema owner for routine restoration.');
  }
  if (!identity.databaseOwned || !identity.schemaOwned || !identity.schemaCanCreate) {
    throw new Error('POSTGRES_RESTORE_URL must use a role that owns the target database and restore schema.');
  }
  if (identity.objectCount !== 0) {
    throw new Error('Restore refused: the target database contains objects.');
  }
}

export function leastPrivilegePgRestoreArguments(
  targetDatabase: string,
  dumpPath: string
): string[] {
  return [
    '--no-password',
    '--clean',
    '--if-exists',
    '--exit-on-error',
    '--no-owner',
    '--no-acl',
    '--single-transaction',
    `--dbname=${targetDatabase}`,
    dumpPath
  ];
}
