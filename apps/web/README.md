# Web

Web uses React, Vite, TypeScript, TanStack Query and Tailwind CSS 4. It provides sign-in, workspace selection by role and SmartSite business screens. Data and access permissions come from the Backend through the shared API client.

## Local configuration and startup

Run the following commands from the `smartsite` repository root. Install Node.js 24.x and pnpm 12.4.2, and configure the Backend using its [README](../backend/README.md).

### Step 1 — Install dependencies and create Web configuration

```sh
pnpm install --frozen-lockfile
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/web/.env')) fs.copyFileSync('apps/web/.env.example','apps/web/.env')"
```

The copy command preserves an existing `.env` file. Open `apps/web/.env` and set the Backend address reachable from your browser.

```dotenv
VITE_API_URL=http://localhost:3000
```

Set the Backend origin only. The API client appends `/api/v1`. If Backend runs on another computer, use an address reachable from the computer opening Web. The Docker service name `backend` belongs to the internal container network. Local browsers use the published host address, such as `http://localhost:3000`.

### Step 2 — Allow the Web origin in Backend

Set the corresponding Web origin in `apps/backend/.env`.

```dotenv
CORS_ORIGINS=http://localhost:5173
```

To support both `localhost` and `127.0.0.1`, include both origins.

```dotenv
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
```

An origin includes the scheme, host and port, without a path. Restart Backend after changing its configuration. Use a consistent hostname for Web and API requests so refresh cookies work with the `SameSite=Strict` policy.

### Step 3 — Start Backend, then Web

After configuring the database and running migrations according to the Backend README, start Backend in the first terminal.

```sh
pnpm dev:api
```

Open `http://localhost:3000/api/v1/health/ready` and check for `ok` status. In a second terminal, build the shared packages and start Web.

```sh
pnpm --filter @smartsite/contracts build
pnpm --filter @smartsite/api-client build
pnpm dev:web
```

Open `http://localhost:5173` and sign in with an account provided by the team. For a new database, create the first Admin using the Backend README. Available workspaces depend on the account's roles and Site scope. Business screens require the accounts and configuration data appropriate to those roles.

After building shared packages and configuring the environment, `pnpm dev` can run Backend and Web together in one terminal.

### Step 4 — Configure optional features

| Web variable                         | Meaning                                                                                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_URL`                       | Backend origin, defaulting to `http://localhost:3000`.                                                                                              |
| `VITE_SMARTSITE_ENABLE_SOURCE_SETUP` | Set to `true` to enable camera source connection setup screens. Source operations also require the corresponding Backend and AI host configuration. |

For example, enable camera source setup in `apps/web/.env`.

```dotenv
VITE_API_URL=http://localhost:3000
VITE_SMARTSITE_ENABLE_SOURCE_SETUP=true
```

Restart Vite after changing `.env`. Browser cameras require camera permission and a secure context, such as `localhost` during development or HTTPS after deployment. Select the correct device on the gate access screen. Face scans also require Backend connectivity to a configured AI identity service with its model and keys.

### Step 5 — Build and preview Web

Before building a preview accessed through `127.0.0.1`, set `VITE_API_URL=http://127.0.0.1:3000` in `apps/web/.env` to keep the hostname consistent. Add `http://127.0.0.1:4173` to Backend's `CORS_ORIGINS` and restart Backend before testing sign-in from preview.

```sh
pnpm --filter @smartsite/contracts build
pnpm --filter @smartsite/api-client build
pnpm --filter @smartsite/web build
pnpm --filter @smartsite/web exec vite preview --host 127.0.0.1 --port 4173 --strictPort
```

The build produces `apps/web/dist`. Open `http://127.0.0.1:4173` to inspect the preview.

For deployment, set `VITE_API_URL` to the public HTTPS Backend address before building and configure CORS for the actual Web origin. Vite embeds `VITE_*` values into JavaScript at build time. Changing the API address for a deployed application requires rebuilding and redeploying Web.

### Running Web with Docker Compose

From the repository root, build and start Web, Backend, PostgreSQL and the migration service.

```sh
docker compose -f infra/compose.yaml up -d --build
```

Open `http://localhost:5173`. Compose supplies `VITE_API_URL` to the Web build through `build.args`. Update that build argument and rebuild the Web image when changing the API address. `apps/web/.env` configures Vite running directly on your computer. See the [Web Dockerfile](../../infra/docker/web.Dockerfile) and [Compose configuration](../../infra/compose.yaml) for image builds. Backend build prerequisites and AI connectivity are covered in the Backend README.

### Protecting configuration

Every `VITE_*` value can appear in the browser bundle. Use these variables for public configuration such as the Backend address and UI feature flags. Keep `DATABASE_URL`, `AUTH_JWT_SECRET`, AI tokens, OpenAI keys and storage credentials in private Backend or AI service configuration. README examples use local addresses and placeholders. Git ignores `.env` files.

### Troubleshooting

| Symptom                                                                 | Action                                                                                                                                     |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Web cannot connect to Backend                                           | Check the health endpoint, `VITE_API_URL` and Backend port. Restart Vite after changing `.env`.                                            |
| Browser reports a CORS error                                            | Check the exact Web origin in `CORS_ORIGINS` and restart Backend.                                                                          |
| Sign-in succeeds but session refresh fails                              | Inspect browser cookies and use consistent Web/API hostnames. For production, check HTTPS and the domain arrangement of both applications. |
| Vite reports port `5173` is in use                                      | Identify the process using the port. Stop the old Web session or choose another port and update CORS accordingly.                          |
| Camera access is denied or fails to open                                | Check browser permissions, secure context and other applications using the device.                                                         |
| Face scanning reports AI unavailable                                    | Check Backend–AI connectivity, model configuration and matching tokens using the Backend README.                                           |
| A deployed application still calls the previous API after an env change | Rebuild and redeploy Web with the updated configuration.                                                                                   |

UI errors use reviewed English/Vietnamese messages based on error type and HTTP status. Unknown errors use a generic message. Known business errors provide recovery or retry guidance. Technical details remain in API responses and Backend logs. Sign-in and password-change screens keep raw exception messages, error JSON and request IDs out of the displayed message.

TanStack Query manages server state. The API client supports timeouts, cancellation and response payload validation.

## MF05/MF06 camera monitoring

Live video continues updating when AI results arrive late. Before rendering, the browser checks the displayed image's session and timestamp. Moving-person boxes disappear when delay exceeds 250 ms. Additional PPE objects appear only on matching frames. When valid AI data is unavailable, the screen distinguishes this state from a zero count.

Run `pnpm --filter @smartsite/web exec playwright test camera-overlay.e2e.ts` to check overlay positioning and expiry in Chrome at widths of 390 and 1366 pixels. The test uses local synthetic images. Real-camera throughput and accuracy require separate measurements.
