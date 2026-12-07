# Sales Order Hub – Bata (Phase 1)

EY colours: EY Yellow `#FFE600`, EY Dark Grey `#2E2E38` and greys from the same family (`src/styles.css`).

Web app for Bata sales users to run their part of the D365 F&O sales cycle without a D365 licence:
upload sales lines from Excel, follow each row until D365 creates the sales order, and review the
order, its line groups (with size matrix) and discounts. Plus a read-only plan assortment (on-hand) view.

## Screens

| Screen | D365 source |
|---|---|
| Upload list + Excel upload | Sales line group buffer (`EYVSalesLineGroupBuffer`) |
| Sales orders | Sales order headers created from the user's uploads (`OrigSalesId`) |
| Sales order – Lines / Header | `SalesOrderHeadersV2`, `SalesOrderLines` (+ Bata extension fields) |
| Sales order – Line groups + size matrix | Bata line group (custom entities) |
| Sales order – Discount details | Sales Order Discount Details (custom entity) |
| Plan assortment | EYV Plan Assortment View – Site + Warehouse required before loading |

Out of scope for phase 1: editing or creating sales orders, confirmation, approval.

## How it works

```
Browser (React)  ──/api──►  Node server (Express)  ──OData──►  D365 F&O
                             • who is the user: Azure App Service authentication
                             • only that user's uploads/orders are returned
                             • D365 token + client secret stay on the server
```

- **Identity.** In production Azure App Service authentication (Easy Auth) signs users in with their
  organisation account. The server reads the user from the platform headers – the browser never says who
  the user is.
- **Data scope.** Every upload row is stamped with the user (`SubmittedBy`) on the server. A user only sees
  their own upload rows, and can only open sales orders that were created from those rows (others get 404).
- **Validation.** The Excel file is checked in the browser for quick feedback and again on the server
  (`shared/uploadColumns.js` – one definition used by both).
- **D365 calls.** Token cached and shared, 30 s timeout, retries on 429/502/503/504 with `Retry-After`,
  `@odata.nextLink` paging, `cross-company=true` + `dataAreaId` filter on every query.
- **Server hardening.** Security headers (CSP, nosniff, frame-ancestors none), rate limit per user,
  2 MB body limit, JSON errors with a request id, one-line JSON logs, `/api/health`, graceful shutdown.

## Run locally

Needs Node 20+.

```bash
npm install
copy .env.example .env        # Windows (macOS/Linux: cp)
npm run dev                   # server on :3001 + web on http://localhost:5173
```

The app has no sample data: it always reads from D365. Before the first run, fill the D365
connection in `.env` (below); the server stops with a clear message if anything is missing.
With `AUTH_MODE=dev` you are signed in locally as `DEV_USER`.

### D365 connection

1. App registration in Entra ID with a client secret; add its client ID in F&O under
   **System administration → Microsoft Entra ID applications**, mapped to a user with the right roles.
2. In `.env`: `FO_URL`, `FO_COMPANY`, `TENANT_ID`, `CLIENT_ID`, `CLIENT_SECRET`.
3. Check entity names (`ENTITY_*`) and field names in `server/d365/mappers.js` – everything marked
   `TODO(verify)` must be confirmed on the dev VM.

## Scripts

| | |
|---|---|
| `npm run dev` | server (auto-restart) + Vite dev server |
| `npm test` | unit + API tests (Vitest, Supertest; use a small test-only data set in `tests/support`) |
| `npm run lint` | ESLint |
| `npm run check` | lint + test + build |
| `npm run build` | production bundle in `dist/` |
| `npm start` | serve `dist/` and `/api` (production) |

## Deploy (Azure Web App, Linux, Node 20)

`deploy/github-actions-deploy.yml` (copy it to `.github/workflows/deploy.yml` in the repo) lints, tests, builds and deploys with OpenID Connect (setup steps are at the
top of the file). Startup command: `node server/index.js`.

**Production settings** (Web App → Configuration):

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` |
| `AUTH_MODE` | `easyauth` |
| `FO_URL`, `FO_COMPANY`, `TENANT_ID`, `CLIENT_ID` | from the app registration |
| `CLIENT_SECRET` | Key Vault reference, not plain text |
| `BUFFER_USER_FIELD` | `SubmittedBy` (or the real field name) |

Turn on **Authentication → Microsoft → Require authentication**. `AUTH_MODE=easyauth` relies on it: with
authentication off, anyone could send the identity header. The server refuses `AUTH_MODE=dev` when
`NODE_ENV=production`.

## Open items for the dev VM

- [ ] Add `SubmittedBy` (user email) to the buffer table + entity.
- [ ] Confirm the buffer entity's public collection name and field names.
- [ ] Line group entities (header + size rows), discount details entity, plan assortment entity – confirm or create.
- [ ] Extension fields on standard entities: line group on sales lines; channel, workflow status, credit hold on header.
- [ ] Cancel Line Group as a custom service / OData action (until then the server answers 501).
- [ ] Confirm the requirement for Cancel Line Group and the meaning of "Mutation Applied".

## Project structure

```
shared/                 used by server and browser
  uploadColumns.js      Excel columns + row validation
  salesService.js       business rules: user scope, ownership, upload, cancel, paging
server/
  index.js              start-up: settings, data source, HTTP server
  app.js                Express app: security, logging, rate limit, routes, errors, static files
  config.js             settings + validation
  middleware/identity.js  user from Azure App Service authentication
  routes/api.js         REST endpoints
  d365/client.js        OData client: token, retry, timeout, paging
  d365/repo.js          D365 repository – the app's only data source
  d365/mappers.js       D365 field names -> app model
src/
  api/                  fetch wrapper + API calls to the server
  components/           layout, data grid, upload drawer, UI kit
  pages/                Uploads & orders, Sales order, Plan assortment
tests/                  Vitest tests (tests/support/fakeRepo.js = test-only data)
```
