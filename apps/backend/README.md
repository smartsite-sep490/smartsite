# Backend

The Backend uses NestJS 12, ESM and TypeScript in the pnpm workspace. It manages accounts, Site, Contractor and Zone permissions, Workforce operations, attendance, gate access and AI integration. Face recognition and camera AI run in the separate `smartsite-ai` repository.

## Local configuration and startup

Run the following commands from the `smartsite` repository root in PowerShell or Linux/macOS. Install Node.js 24.x, pnpm 12.4.2 and Docker Compose if using local PostgreSQL. Check your tools with `node --version`, `pnpm --version` and `docker compose version`.

### Step 1 — Install dependencies and create the configuration file

```sh
pnpm install --frozen-lockfile
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/backend/.env')) fs.copyFileSync('apps/backend/.env.example','apps/backend/.env')"
```

The copy command preserves an existing `.env` file. Open `apps/backend/.env` in your editor to configure the service. Values in `.env.example` are intended for local development. Replace placeholders written as `<...>` with your own values before running commands.

### Step 2 — Choose a database

**Local PostgreSQL**

Keep the sample `DATABASE_URL` from `.env.example` and start the database.

```sh
docker compose -f infra/compose.yaml up -d postgres --wait --wait-timeout 60
```

A Backend running directly on your computer connects through `localhost:5432`. When switching from Neon to local PostgreSQL, also check `DIRECT_URL` and `DATABASE_URL_UNPOOLED`, because the migration CLI gives these variables priority over `DATABASE_URL`.

**PostgreSQL on Neon**

Obtain a direct PostgreSQL connection string with TLS from a project you are authorized to use, then enter it privately in `apps/backend/.env`. The same direct URL can serve runtime and migration connections.

```dotenv
DATABASE_URL=postgresql://<db-user>:<url-encoded-password>@<direct-db-host>/<database>?sslmode=require
```

If runtime uses a pooled URL, also provide a direct URL in `DIRECT_URL` or `DATABASE_URL_UNPOOLED`. Migration URL priority is `DIRECT_URL`, `DATABASE_URL_UNPOOLED`, then `DATABASE_URL`. Check that these URLs point to the intended database. For Neon, the CLI rejects migrations through a pooled endpoint without a direct URL.

### Step 3 — Check the Backend configuration

| Variable                     | Configuration                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                       | `3000` for this local setup.                                                                                              |
| `DATABASE_URL`               | The PostgreSQL connection selected in step 2.                                                                             |
| `CORS_ORIGINS`               | `http://localhost:5173`. Add the corresponding origin if opening Web through `127.0.0.1`, separating entries with commas. |
| `AUTH_JWT_SECRET`            | The JWT signing secret. Use a separate secret of at least 32 characters without whitespace for deployed environments.     |
| `SMARTSITE_AI_SERVICE_TOKEN` | A private token shared between the Backend and AI service.                                                                |
| `SMARTSITE_AI_IDENTITY_URL`  | `http://127.0.0.1:8000` when Backend and AI both run directly on the same computer.                                       |
| `LOG_FORMAT`                 | `pretty` for development, or `json` for production and Docker images.                                                     |
| `STORAGE_PROVIDER`           | `LOCAL` for local file storage, or `R2` after configuring private object storage.                                         |
| `STORAGE_LOCAL_ROOT`         | An absolute writable directory. Keep the same directory across runs to retain access to uploaded files.                   |

Development loads `apps/backend/.env`. Variables already set in the terminal take priority over this file. Restart the Backend after changing `.env`. Production receives configuration through runtime environment variables or a secret manager and skips the local `.env` file.

`RESEND_API_KEY` and `RESEND_FROM_EMAIL` configure email delivery. `OPENAI_API_KEY` supports on-demand document analysis. With `STORAGE_PROVIDER=R2`, configure all four variables `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. Supply real values privately in the relevant environment when using these features.

### Step 4 — Run migrations and create the first Admin

```sh
pnpm --filter @smartsite/backend db:migrate:run
```

Migrations update the database selected by the CLI configuration in step 2. For a new database, create the first Admin with the following command and enter the requested details in the terminal. Password input is hidden.

```sh
pnpm --filter @smartsite/backend auth:bootstrap-admin
```

Bootstrap is available when no active global Admin exists. For an existing database, use an account provided by the team. Accounts, Sites, Workers and schedules must be provisioned separately after creating or migrating a database.

### Step 5 — Start the Backend and check connectivity

```sh
pnpm dev:api
```

Keep this terminal running and open the following addresses in your browser.

| Address                                     | Expected result                                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `http://localhost:3000/api/v1/health/live`  | The API process responds with `status` set to `ok`.                                                                   |
| `http://localhost:3000/api/v1/health/ready` | The database connection is ready. When production MF06 is enabled, the endpoint also checks its release requirements. |
| `http://localhost:3000/api/docs`            | Swagger API documentation in development.                                                                             |

Open another terminal to start Web using the [Web README](../web/README.md). Once configuration is complete, `pnpm dev` can run Backend and Web together.

### Step 6 — Connect the face recognition service when needed

Place the `smartsite-ai` repository next to `smartsite`. From the AI repository directory, install and run the identity profile following the [SmartSite AI instructions](https://github.com/smartsite-sep490/smartsite-ai#requirements).

```sh
uv python install 3.12.13
uv sync --frozen --extra identity
uv run --frozen --extra identity smartsite-ai
```

Before startup, configure the AI service using its own `.env.example`, including an approved model, model directory, service token and template encryption key. Building InsightFace for the `identity` profile on Windows requires Microsoft C++ Build Tools. The commands above start the identity service. Camera PPE/Zone processing has separate worker and configuration instructions in the AI repository.

| Backend setting               | Corresponding AI configuration                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMARTSITE_AI_IDENTITY_URL`   | The AI API HTTP(S) address reachable from the Backend process.                                                                                    |
| `SMARTSITE_AI_SERVICE_TOKEN`  | The same value as `SMARTSITE_AI_IDENTITY_SERVICE_TOKEN` for face verification and `SMARTSITE_AI_BACKEND_SERVICE_TOKEN` when AI calls the Backend. |
| `AI_CONFIGURATION_CAMERA_IDS` | Camera UUIDs permitted to read configuration during camera integration. An empty list denies these reads.                                         |

Keep `SMARTSITE_AI_IDENTITY_TEMPLATE_ENCRYPTION_KEY` in private AI configuration and retain it to read existing encrypted templates. Backend API readiness and face verification availability are checked separately. Face operations can report the AI service as unavailable when the model is missing, the token is incorrect or the service is stopped.

### Running with Docker Compose

After preparing configuration, start Web, Backend and PostgreSQL from the repository root.

```sh
docker compose -f infra/compose.yaml up -d --build
docker compose -f infra/compose.yaml ps
```

Compose runs the `migrate` service before starting Backend. Web is available at `http://localhost:5173` and Backend at `http://localhost:3000`. The Backend build checks the reviewed release manifest. Follow the [release instructions](../../infra/releases/README.md) if an inventory or hash check fails.

Compose resolves `${...}` values from the shell environment or a file supplied through `--env-file`, and passes variables declared in each service. Review the [Compose configuration](../../infra/compose.yaml) when adding variables, as `apps/backend/.env` is not automatically passed in full to containers. Inside the Compose network, Backend uses `postgres:5432` for local PostgreSQL and `ai:8000` for AI. To include AI, prepare its model and keys following the AI repository instructions, then run `docker compose -f infra/compose.yaml --profile ai up -d --build`.

### Protecting configuration and troubleshooting

Keep database URLs, JWT secrets, service tokens, OpenAI keys, R2 credentials and email keys in Git-ignored `.env` files or a secret manager. `VITE_*` variables are bundled into the browser application, so they should contain public configuration such as the API address. Share only variable names and sanitized error codes when reporting configuration problems.

| Symptom                                                      | What to check                                                                                                    |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Configuration error during Backend startup                   | Compare variable names and formats with `.env.example`, check variables already set in the terminal and restart. |
| Database unavailable or migration connection failure         | Check the host, port, TLS and database user permissions. For a local setup, check the PostgreSQL container.      |
| Migrations still use the old database after changing the URL | Check `DIRECT_URL`, `DATABASE_URL_UNPOOLED` and terminal variables that take priority over `.env`.               |
| Missing table or column                                      | Run migrations against the database and schema used by the application.                                          |
| Web reports a CORS or login origin error                     | Add the exact Web origin to `CORS_ORIGINS` and restart Backend.                                                  |
| Face verification reports AI unavailable                     | Check the AI process, model, matching tokens and the URL reachable from Backend.                                 |

Build with `pnpm --filter @smartsite/backend build`, then run the compiled application with `pnpm --filter @smartsite/backend start`.

## Worker document validation

The Backend validates protected images and PDFs before storage. Put Poppler's `pdfinfo` and `pdftoppm` on PATH for local PDF uploads. The Backend container includes them. Representatives can explicitly request AI analysis for draft certificates. See [Worker documents](../../contracts/worker-documents.md) for permissions and testing.

## Module boundaries

Workforce is organized into `directory`, `teams`, `scheduling`, `attendance`, `identity`, `access` and `notifications`. The `workforce.module.ts` file composes these modules and retains exports used by Safety. Controllers, services and DTOs are grouped by workflow. See the [Workforce source](src/modules/workforce) for MF03/MF07, Face/QR and module relationships.

```text
AppModule
  ├── ConfigModule       → validated Zod configuration
  ├── LoggerModule       → sanitized Pino logging
  ├── HealthModule       → DatabaseModule
  ├── AuthModule         → user sessions and AI service tokens
  ├── UsersModule        → Admin/Worker accounts
  ├── SitesModule        → DatabaseModule, AuthModule
  ├── CamerasModule      → DatabaseModule, SitesModule, ZonesModule, AuthModule
  └── AiIntegrationModule
        ├── DatabaseModule
        ├── AuthModule
        ├── ZonesModule
        └── SafetyModule → ZonesModule
```

| Location                            | Responsibility                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `app.module.ts`, `configure-app.ts` | Module composition and shared HTTP bootstrap for runtime and tests.                  |
| `config/`                           | Environment schemas and inferred types, with CLI configuration independent of HTTP.  |
| `database/`                         | TypeORM Data Mapper, entities, migrations, connections and readiness.                |
| `common/http/`, `observability/`    | Request IDs, public errors, request limits and safe logging.                         |
| `modules/health`                    | Liveness and readiness through DatabaseModule.                                       |
| `modules/auth`                      | Login, sessions, Admin guards and AI service tokens.                                 |
| `modules/users`                     | Account creation, listing, details, enable/disable and password reset.               |
| `modules/sites`                     | Site creation, reads and renaming through Admin APIs.                                |
| `modules/cameras`                   | Camera/Region management, configuration revisions and AI configuration snapshots.    |
| `modules/zones`                     | Zones, policy locking after Region linking, context resolution and Zone permissions. |
| `modules/safety/alerts`             | Candidate evaluation and alert grouping using exported Zone providers.               |
| `integrations/ai`                   | Observation ingestion and camera-allowlisted configuration snapshots.                |

Controllers handle HTTP concerns. Modules communicate through exported providers and respect each other's persistence boundaries. Add modules for implemented business behavior. See [AGENTS.md](AGENTS.md) for engineering rules.

## Identity review within an observation

`SafetyModule` registers manual review at `GET /api/v1/sites/:siteId/safety-alerts/:alertId/detections/:eventId/identity-subjects`, the `/workers` picker and the `/:personObservationIndex/decisions` history/command routes. These routes require an active account that has changed its temporary password and has the Safety Officer role for the exact Site. A global Admin role alone does not grant identity review.

The reader uses the exported `WorkforceConfigurationService` and loads Workers by UUID and Site. RESOLVE locks the Worker in the transaction storing the decision. The paginated picker returns `id`, `siteId`, `externalId`, `displayName` and `isActive`. Review applies to one PERSON in one event. Corrections and CLEAR retain the audit trail. Zone permissions and the original entry decision stay governed by their respective workflows, and reviewed identity stays scoped to that observation.

Before deployment, run the reviewed migrations and confirm that both observation identity tables exist. Startup leaves migration execution to the deployment process. Audit-bearing rollbacks require backups and a reviewed recovery plan. Real-data deployment also requires retention and access policies. Local verification uses synthetic data and a separate database.

## Environment configuration

Zod validates configuration before startup. `BackendEnvironment` is inferred from the schema, and services use `ConfigService<BackendEnvironment, true>`. Add environment fields to the schema, examples, documentation and regression tests together.

Development loads `apps/backend/.env`, with process variables taking priority. Production and test skip this file. Set `NODE_ENV` **before importing the application** when selecting production or test. The test runner sets `NODE_ENV=test` before imports and removes inherited runtime configuration.

For production after building, supply required settings through environment variables or a secret manager.

```powershell
# PowerShell
$env:NODE_ENV = 'production'
pnpm --filter @smartsite/backend start
```

```sh
# Linux/macOS
NODE_ENV=production pnpm --filter @smartsite/backend start
```

| Variable                                          | Local default or meaning                                                                                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                        | Defaults to `development`. Accepts `development`, `test` and `production`.                                                                                                        |
| `PORT`                                            | `3000`.                                                                                                                                                                           |
| `DATABASE_URL`                                    | Local Compose PostgreSQL connection. Must be supplied explicitly in production.                                                                                                   |
| `DATABASE_TIMEOUT_MS`                             | `2000` for connection/readiness timeout.                                                                                                                                          |
| `CORS_ORIGINS`                                    | Defaults to `http://localhost:5173`. Comma-separated exact HTTP(S) origins. Required in production. An empty value disables cross-origin browser reads.                           |
| `AUTH_JWT_SECRET`                                 | HS256 signing secret. Production requires a separate value with at least 32 characters and no whitespace.                                                                         |
| `SMARTSITE_AI_SERVICE_TOKEN`                      | Development sample in `.env.example`. Production requires a separate secret with at least 32 characters and no whitespace.                                                        |
| `AI_CONFIGURATION_CAMERA_IDS`                     | UUIDs of cameras whose configuration AI may read. Defaults to an empty deny-all list.                                                                                             |
| `EVIDENCE_LOCAL_ROOT`                             | Optional absolute local JPEG evidence directory for development/demo. Must be a real directory without symlinks or junctions. Production object storage is configured separately. |
| `LOG_LEVEL`                                       | Defaults to `info`. Accepts `fatal`, `error`, `warn`, `info`, `debug`, `trace` and `silent`.                                                                                      |
| `LOG_FORMAT`                                      | `pretty` is available in development. Test and production use `json`. Runtime images omit `pino-pretty`.                                                                          |
| `HTTP_RATE_LIMIT_TTL_MS`, `HTTP_RATE_LIMIT_LIMIT` | `60000` and `120` for the general HTTP window and quota.                                                                                                                          |
| `AI_RATE_LIMIT_TTL_MS`, `AI_RATE_LIMIT_LIMIT`     | `60000` and `600` for the separate AI ingestion quota.                                                                                                                            |
| `ALERT_COOLDOWN_SECONDS`                          | `60` for alert grouping cooldown.                                                                                                                                                 |
| `MAX_PAST_EVENT_AGE_SECONDS`                      | `300` for event age limits.                                                                                                                                                       |
| `MAX_FUTURE_CLOCK_SKEW_SECONDS`                   | `30` for permitted future clock skew.                                                                                                                                             |

Rate limit TTL and quota values must be safe positive integer strings. The maximum TTL is `2147483647` ms to avoid Node timer overflow. `DIRECT_URL` and `DATABASE_URL_UNPOOLED` select migration connections. `TEST_DATABASE_URL` is reserved for integration tests. Keep real connection strings, tokens, `.env` and `.env.test` outside Git.

Generate production service tokens from at least 32 random bytes, for example using `openssl rand -base64 32`, and supply the result through a secret manager.

## HTTP, errors and logging

- API routes use `/api/v1`. Swagger UI and schema are available in development. JSON and URL-encoded requests have a 1 MB limit.
- The global `ValidationPipe` whitelists DTO fields and rejects unknown fields. Type conversion must be explicit. Raw AI payloads stay intact until Ajv/canonical contract validation and hashing.
- Helmet provides security headers. CORS accepts configured origins, enables credentials and allows `X-Request-Id` access. Trusted proxy settings require explicit configuration before deployment behind an ingress.
- Response headers, error bodies and logs share one `X-Request-Id`. One header matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` is accepted. Missing, invalid or repeated headers receive a server-generated UUID.
- Public errors use the envelope below. `message` is a string. Validation details use stable `issues` entries with JSON Pointer paths. Typed `PublicHttpException` controls exposed messages, codes and details. Other HTTP exceptions receive safe status-based messages. Timestamps use UTC RFC 3339 and paths omit query strings. Only allowed AI issues and readiness metadata are retained.

```json
{
  "success": false,
  "statusCode": 400,
  "code": "BAD_REQUEST",
  "message": "Bad Request",
  "requestId": "27f0949c-b08d-49c8-a22b-8f788c665b71",
  "timestamp": "2026-09-21T00:00:00.000Z",
  "path": "/api/v1/example"
}
```

Pino records request IDs and recursively sanitized operational context. Sanitization covers nested objects, arrays, error messages and causes, excluding request bodies, raw evidence, query strings, authorization headers, cookies, tokens and database URLs. `pino-pretty` supports development outside the container.

Rate limit state is held **per instance**. Health endpoints are exempt and AI uses its separate quota. Exceeding a quota returns `429` with `Retry-After`. The 120/600 per-minute settings are initial configuration values. Tune them using camera counts, retries, backpressure, ingress behavior and replica counts.

`GET /api/v1/health/live` checks process availability. `GET /api/v1/health/ready` runs a timed `SELECT 1` and returns `503` for an unavailable database. `POST /api/v1/integrations/ai/events` requires a service Bearer token, preserves raw events, checks idempotency and creates or groups technical alerts when enough context exists. Connections close on shutdown. Model, user permission and camera readiness need their own checks. See the [health contract](../../contracts/health-v1.md).

Safety Alert details return selected evidence metadata. The global Admin or the Site's Safety Officer can retrieve JPEG evidence through `GET /api/v1/sites/:siteId/safety-alerts/:alertId/detections/:eventId/evidence/:evidenceIndex`. The route checks Site scope, alert-event mapping, URI, directory/file containment, file type and size. Responses use `private, no-store` and keep raw URIs and filesystem paths private. Local evidence access requires `EVIDENCE_LOCAL_ROOT`. See the [MF05/MF06 runbook](../../docs/operations/mf05-mf06-local-demo.md).

## Database and migrations

TypeORM Data Mapper (`@nestjs/typeorm`, `typeorm`, `pg`) manages Sites, Cameras, Zones, observation Regions, raw AI events, Safety Alerts and detection mappings. `synchronize: false` and `migrationsRun: false` apply in every environment. Schema changes require reviewed migrations and real PostgreSQL integration tests.

A Contractor is global and may participate in several Sites through time-bounded `contractor_site_participation` records. MF07 APIs under `/sites/:siteId/contractors` create a Contractor or link an existing Contractor with the same code and name to a Site in one transaction. Conflicting names and inactive Contractors are rejected. Scheduling requires the Representative's Site role and `contractor_representative_assignment`. This assignment also creates the `contractor_representative_grant` used by Workforce and Face gate workflows. Expired participation prevents new MF07 authorization. An assigned Representative assigns Worker Schedules. The Site Manager creates and allocates shifts to Contractors.

For databases with older MF07 migrations preceding `IdentityAccessScope`, the migration moves `contractor.site_id` to participation records and backfills grants while retaining Contractor and Worker IDs. Duplicate Contractor codes across Sites block migration because codes become globally unique. Back up and reconcile existing records before migration, and rehearse on a database copy. Preserve legacy ownership when planning a rollback.

Admin manages Sites, Cameras and Regions. The assigned Site Manager manages Contractors, Representative accounts and Zone configuration. New account passwords are immediately usable. A Site permits at most one SITE_MANAGER assignment, including disabled accounts. `SingleSiteManager1791936000000` blocks legacy duplicates for the team to resolve. `POST /sites/:siteId/contractors/:contractorId/representative-accounts` creates and links the account atomically, accepting username, display name and temporary password. `GET /sites/:siteId/representative-accounts` returns that Site's Representatives.

Admin can read Zones. Zone creation and updates belong to the assigned Site Manager. Camera Region or status updates require the current `configurationVersion` and execute in a transaction. Once a Zone has a linked Region, its `type`, `restrictionPolicy` and `requiredPpe` are permanently locked. Names remain editable. Snapshots contain active Regions and are validated against the Backend–AI contract. Services must check authorization in addition to filtering by Site ID.

### Accounts and configuration APIs

Run migrations, then create the initial Admin interactively.

```sh
pnpm --filter @smartsite/backend db:migrate:run
pnpm --filter @smartsite/backend auth:bootstrap-admin
```

By default, bootstrap prompts for username, display name and a temporary password. Password entry is hidden. Alternatively, configure the following privately in `apps/backend/.env` and rerun bootstrap.

```dotenv
BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_DISPLAY_NAME=Initial Admin
BOOTSTRAP_ADMIN_PASSWORD=<your-private-initial-admin-password>
```

Bootstrap prompts for any missing values. Remove `BOOTSTRAP_ADMIN_PASSWORD` from the private file after successful account creation. Bootstrap requires that no active global Admin exists, including after migrations retaining inactive legacy Workers.

Admin signs in through `POST /api/v1/auth/login` and can change the temporary password through `POST /api/v1/auth/change-password` before signing in again. Access tokens are 15-minute HS256 JWTs carrying `sub`, `sid`, `typ`, `iat`, `exp`, `iss` and `aud`. Permissions are reread from PostgreSQL. Refresh sessions have a 30-day absolute expiry and rotate through `POST /api/v1/auth/refresh`. Logout, password changes/resets, account disabling and role changes revoke sessions immediately. Accounts are provisioned through authorized account-management workflows.

New passwords require 8–128 characters, at least one uppercase letter, one number and one special character. Lowercase letters are optional. New MF01 Worker accounts use the default `12345678` when no `temporaryPassword` is supplied. Workers can sign in immediately and may change their password using the policy above. Existing account passwords remain valid until changed or reset.

Web sends `clientType=WEB` and receives the access token in JSON. Its refresh token uses a host-only `HttpOnly`, `SameSite=Strict` cookie with `Path=/api/v1/auth` and `Secure` in production. Login, refresh and logout require an allowed Origin. Mobile sends `clientType=MOBILE` and receives both tokens in JSON for secure storage. Cookie and JSON refresh credentials must remain separate.

`GET /api/v1/auth/me` returns the account and `roleAssignments`. Admin provisions accounts through `POST /api/v1/users`, replaces role assignments atomically through `PUT /api/v1/users/:id/role-assignments`, reads account lists/details, enables/disables accounts and resets passwords. `ADMIN` uses `siteId=null`. Other roles, including `CONTRACTOR_REPRESENTATIVE` and `WORKER`, require an existing Site. One account can have different roles at several Sites. The Backend evaluates the applicable role and scope for each request.

MF01 saves drafts within Site and Contractor scope. Each valid bulk-creation row creates a `WORKER` account, profile, draft documents and an email request. Duplicate usernames or emails return row-level errors and roll back that row's transaction. `GET /api/v1/sites/:siteId/contractor-worker-account-options` lists active Contractors assigned to the Representative. `PUT /api/v1/sites/:siteId/contractors/:contractorId/workers/:workerId` uses a snapshot to edit, suspend or restore Workers. See [MF01 Worker onboarding](../../contracts/mf01-worker-onboarding.md).

PostgreSQL sequences assign Worker codes such as `W000001`. The UI displays them read-only. Existing codes are retained and transaction rollback can leave sequence gaps.

AI reads `GET /api/v1/integrations/ai/cameras/:cameraId/configuration` using the service token. `AI_CONFIGURATION_CAMERA_IDS` contains comma-separated Camera UUIDs. An empty value denies all camera configuration reads. Unlisted or missing Cameras return 404, inactive Cameras return 409, and active Cameras without Regions return `regions: []`. The response keeps Worker, Zone policy and RTSP credentials outside this configuration boundary. The allowlist applies to configuration reads.

Login is limited to five attempts per minute per IP, refresh to ten per minute per IP, and password changes to five per minute per user. Quotas use per-instance memory. Business modules verify the paired `requiredRole + targetSiteId`. Creating a Worker account is followed by the separate current eligibility checks for Site, Zone and gate access.

The CLI uses `src/database/typeorm.data-source.ts` with database-only configuration. It loads `apps/backend/.env` in development and skips it in test/production. A URL supplied in process environment takes priority over URLs in the file. Within the selected group, priority is `DIRECT_URL > DATABASE_URL_UNPOOLED > DATABASE_URL`. Thus, a process `DATABASE_URL` overrides an old `DIRECT_URL` in the file. Neon migration connections require a direct URL. Runtime uses `DATABASE_URL`.

These scripts build before running the CLI.

```sh
pnpm --filter @smartsite/backend db:migrate:show
pnpm --filter @smartsite/backend db:migrate:run
pnpm --filter @smartsite/backend db:migrate:revert
pnpm --filter @smartsite/backend db:migrate:generate src/database/migrations/DescribeChange
```

`generate` requires a database at the current migration state. Review generated SQL before committing. After building, run the CLI directly to avoid rebuilding.

```sh
pnpm --filter @smartsite/backend typeorm migration:show -d dist/database/typeorm.data-source.js
pnpm --filter @smartsite/backend typeorm migration:run -d dist/database/typeorm.data-source.js
```

Docker Compose runs `migrate` before Backend. Staging/production deployments run controlled migrations before deploying code that needs new schema. Review rollback and data compatibility. `revert` rolls back the latest migration, and backups remain necessary.

### Switching PostgreSQL or Neon databases

Run the following from the repository root in Git Bash or PowerShell.

```sh
pnpm --filter @smartsite/backend db:migrate:run
```

The migration CLI defaults to the full `tracked-v17-identification-ppe-authority` profile and the `public` schema. `DATABASE_SCHEMA` in the process can select another schema. Explicitly setting `SMARTSITE_DB_MIGRATION_PROFILE` still requires an explicit `DATABASE_SCHEMA`. Already applied migrations are retained. Worker activation, data seeding and authority epoch activation are separate steps.

The explicit `tracked-v18-identification-ppe-mask-authority` profile adds guarded Mask storage to the full authority chain. It requires an explicit schema and retains journal, exact-time and retrospective migrations. The `tracked-v18-identification-ppe-mask` profile covers storage and management. Operational release and epoch qualification follow their own process. See the [Mask authority profile](../../docs/architecture/mask-authority-profile.md).

To use one connection URL, obtain a **direct PostgreSQL URL** with TLS for Neon. Update `DATABASE_URL` privately in `apps/backend/.env` and the Cloud Run runtime configuration. Remove obsolete `DIRECT_URL` or `DATABASE_URL_UNPOOLED` settings when no longer needed because they have higher priority within their selected group. The URL selects the Neon project and database and must include a valid account with migration permissions.

Backend accepts database owner accounts such as `neondb_owner` locally and in production. Owners can modify or remove database objects, so audit history is not isolated from holders of those credentials. Schema/session, reviewed release, authentication and Site/Zone checks still apply. MF06 workflows using authority history require an activated epoch under the release procedure. Initial data seeding is separate.

After review and release, a database switch updates the local and Cloud Run URLs, runs `db:migrate:run`, deploys a revision using the new URL and checks `/api/v1/health/ready`. Transfer or seed accounts and data as needed. Local migrations update the Neon database selected by the URL. Cloud Run using the same database shares that migration state.

`ZoneEntryTrackIdRange1790812800001` widens `zone_entry_decision.track_id` from PostgreSQL `integer` to `bigint` with a `0..9007199254740991` constraint matching observation contract v1. Run it before deploying the new transformer. API `trackId` values remain JSON numbers. Downgrading to `integer` fails atomically if IDs exceed `2147483647`. Use a forward fix or reviewed restore procedure when such IDs exist.

`ObservationIdentityReview1790899200000` permits rollback only when both head and audit tables are empty. Existing review decisions cause rollback to fail before schema changes. Use a forward fix or reviewed backup/restore procedure. Triggers block decision updates/deletes, and runtime database accounts must lack TRUNCATE and DDL privileges. Database owners and superusers can bypass this isolation. Synthetic fixtures may be cleared only in the separate test database.

Observation-level identity review is registered in `SafetyModule` with exact Site Safety Officer authorization. Its scope is `EXACT_OBSERVATION`. Existing permission decisions and alerts retain their original semantics. If an image expires or a Camera is deleted, history, replay and CLEAR can use valid stored snapshots. New RESOLVE decisions require suitable evidence. Web and API client response validators use the browser-safe `@smartsite/contracts/management` entry.

### Local Neon configuration

Obtain connection details from an authorized Neon project and enter them privately in `apps/backend/.env` as described in step 2. Configure a direct URL for migrations and verify the target database before running commands.

Git ignores `apps/backend/.env`. Backend development loads this file. CI, staging and production use secret-managed configuration. Integration tests use the separate local PostgreSQL test database described below.

## Testing and quality gates

Unit/HTTP tests run through `scripts/run-tests.mjs --prepare`. The runner holds an exclusive lock from compilation preparation until all tests complete. `test` and `test:integration` share this lock. Overlapping runs report the owner PID and stop before modifying build files, preventing mid-run `MODULE_NOT_FOUND` errors. The lock is stored at `apps/backend/node_modules/.smartsite-backend-test.lock` and is removed on normal exit. Remove a stale lock only after confirming its owner has stopped. Keep direct cleanup and compilation outside active runner sessions.

The runner sets `NODE_ENV=test` before imports, removes inherited runtime configuration and skips local runtime env files. HTTP tests use database stubs.

Integration tests accept `TEST_DATABASE_URL` from the process or an explicitly created `apps/backend/.env.test`. Validation permits only `localhost`, `127.0.0.1` or `[::1]`, with both user and database named `smartsite_test` and no query or fragment. The test DataSource is independent of runtime/CLI configuration. The runner migrates the test database once, then executes test files sequentially with `--test-concurrency=1`. Individual race tests still exercise concurrent operations.

```sh
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/backend/.env.test')) fs.copyFileSync('apps/backend/.env.test.example','apps/backend/.env.test')"
docker compose -f infra/compose.yaml --profile test up -d postgres-test --wait --wait-timeout 60
pnpm --filter @smartsite/backend test
pnpm --filter @smartsite/backend test:integration
```

The `test` profile uses PostgreSQL 18 at `127.0.0.1:5433`, user/database `smartsite_test` and the fake local-only password `smartsite_test_only`. Its separate tmpfs data is lost when the container stops. Integration tests can modify and delete fixtures in this test database.

CI supplies `TEST_DATABASE_URL=postgresql://smartsite_test:smartsite_test_only@127.0.0.1:5433/smartsite_test`. A separate step checks CLI migrations on development PostgreSQL. Compose build/readiness smoke checks cover the complete application startup path.

Run the quality gates before a PR and record actual results.

```sh
pnpm install --frozen-lockfile
pnpm peers check
pnpm check
pnpm --filter @smartsite/mobile check:dependencies
pnpm --filter @smartsite/backend test:integration
docker compose -f infra/compose.yaml up -d --build --wait --wait-timeout 120
node -e "Promise.all(['http://localhost:3000/api/v1/health/ready','http://localhost:5173/healthz'].map(async u=>{const r=await fetch(u,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error(u+': '+r.status)})).catch(e=>{console.error(e.message);process.exit(1)})"
docker compose -f infra/compose.yaml --profile test down
```

Report integration or smoke checks blocked by unavailable Docker or databases. CI configuration is in [application-checks.yml](../../.github/workflows/application-checks.yml). The commands above are verification instructions. Record successful execution separately.

## Checklist inspection timing

New Web requests send `inspectionDate` (`YYYY-MM-DD`), `timezone` and `reportDueAt` (RFC 3339). Optional `startsAt`/`endsAt` reference an existing work window and must be supplied together. A date-only assignment requires an overlapping active team/Contractor Zone grant on that day. A referenced window requires full grant coverage. Late reports remain submittable. Recording a report does not authorize work.

Legacy requests containing only a work window remain accepted. Migration `ChecklistInspectionTiming1795900000000` derives the legacy inspection date in Vietnam time, preserves the original window and leaves the reporting deadline unset. Rollback refuses to discard new timing data. Checklist states, evidence and audit history retain their existing behavior.

## Dependencies and operational considerations

| Dependency                             | Purpose                                                   |
| -------------------------------------- | --------------------------------------------------------- |
| `zod`                                  | Environment validation and inferred types.                |
| `class-validator`, `class-transformer` | HTTP DTO validation with explicit type conversion.        |
| `helmet`                               | Standard security headers.                                |
| `@nestjs/throttler`                    | Separate HTTP and AI rate limit quotas.                   |
| `nestjs-pino`, `pino`, `pino-http`     | Structured logging, request correlation and sanitization. |
| `pino-pretty` (development)            | Readable development logs outside runtime images.         |
| Ajv in contracts                       | Canonical AI contract validation.                         |

Production qualification requires environment-specific verification of Site/Contractor/Zone permissions, Worker recognition, proxy configuration, shared quotas across replicas, retention, backup and deployment operations. Backend and authorized users own identity confirmation, Zone access, violations and incident closure decisions. Another team member must review changes before merge.

## Explicit Mask-capable tracked runtime

The tracked runtime policy accepts wire versions `1.6.0`, `1.7.0` and `1.8.0`. Operators explicitly select `1.8.0` for reviewed Mask observations. It requires compatible Mask storage schema, a generation wire fence and an issued v2.1 policy bundle. Startup fails closed when prerequisites are missing or modified. Older wire versions retain their existing validation and behavior.

Runtime enablement, scoped service credentials, release review and epoch rollout are configured separately. Missing Mask and other configured missing items share the existing tracked subject episode and Officer inbox revision. Repeated frames reuse that episode. Harness and hook remain positive object evidence only, without missing-item, wearing or anchorage conclusions.
