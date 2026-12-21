import { describe, expect, it } from 'vitest';
import { leastPrivilegePgRestoreArguments, validateRestoreAuthorization, validateRestoreTargetIdentity } from '../src/database/restore-safety.js';

describe('restore safety', () => {
  it('requires explicit target authorization and refuses source/target equality', () => {
    expect(() => validateRestoreAuthorization('restore_db', 'source_db', undefined))
      .toThrow(/POSTGRES_RESTORE_AUTHORIZED_DATABASE/);
    expect(() => validateRestoreAuthorization('other_db', 'source_db', 'restore_db'))
      .toThrow(/authorized restore database/);
    expect(() => validateRestoreAuthorization('source_db', 'source_db', 'source_db'))
      .toThrow(/target database name matches/);
  });

  it('accepts a non-superuser owner and rejects unsafe targets', () => {
    expect(() => validateRestoreTargetIdentity({
      database: 'restore_db',
      role: 'restore_admin',
      isSuperuser: false,
      databaseOwned: true,
      schemaOwned: true,
      schemaCanCreate: true,
      objectCount: 0
    })).not.toThrow();
    expect(() => validateRestoreTargetIdentity({
      database: 'restore_db',
      role: 'restore_admin',
      isSuperuser: true,
      databaseOwned: true,
      schemaOwned: true,
      schemaCanCreate: true,
      objectCount: 0
    })).toThrow(/non-superuser/);
    expect(() => validateRestoreTargetIdentity({
      database: 'restore_db',
      role: 'restore_admin',
      isSuperuser: false,
      databaseOwned: true,
      schemaOwned: false,
      schemaCanCreate: true,
      objectCount: 0
    })).toThrow(/owns the target database and restore schema/);
    expect(() => validateRestoreTargetIdentity({
      database: 'restore_db',
      role: 'restore_admin',
      isSuperuser: false,
      databaseOwned: true,
      schemaOwned: true,
      schemaCanCreate: true,
      objectCount: 1
    })).toThrow(/contains objects/);
  });

  it('uses ownership-neutral, ACL-neutral pg_restore arguments', () => {
    expect(leastPrivilegePgRestoreArguments('restore_db', 'C:\\temp\\verified.dump')).toEqual([
      '--no-password',
      '--clean',
      '--if-exists',
      '--exit-on-error',
      '--no-owner',
      '--no-acl',
      '--single-transaction',
      '--dbname=restore_db',
      'C:\\temp\\verified.dump'
    ]);
  });
});
