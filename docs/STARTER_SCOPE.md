# Starter scope and implementation boundaries

## Implemented in this scaffold

- TypeScript workspace and build configuration.
- Electron secure window defaults: context isolation enabled, Node integration disabled, sandbox enabled.
- Narrow preload bridge for status and product operations.
- Loopback-only Express API.
- MongoDB connection to a configured database.
- Product create/list demonstration with request validation.
- Basic API tests using a fake repository.

## Not implemented

Authentication and authorization; tenant and branch resolution; Cloud control plane; subscriptions and licensing; payment providers; tax/eTIMS; M-Pesa; sales/checkout; stock ledger; purchases; customer/supplier records; reports; migrations; sync; backups; local database installation/management; installer signing; production update system.

## Development security posture

The API is designed for local development and binds to `127.0.0.1`. Product routes have no authentication in this starter. Do not change the bind address to `0.0.0.0` or expose the API on a LAN/Internet. Do not use real customer or financial data until access control, audit, backup, recovery and operational safeguards are implemented and reviewed.
