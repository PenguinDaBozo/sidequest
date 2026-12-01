# SideQuest on Cloudflare

SideQuest uses Cloudflare Pages for the frontend, a Cloudflare Worker for the API, D1 for application data, and Cloudflare Access for verified MIT email sign-in. The app does not use a hosted Node server, MongoDB at runtime, or payment processing.

```mermaid
flowchart LR
  U[Browser] --> A[Cloudflare Access<br/>verified @mit.edu]
  A --> P[Cloudflare Pages<br/>Vite frontend]
  P -->|/api service binding| W[sidequest-api Worker]
  W --> D[(Cloudflare D1)]
```

## Cloudflare resources

1. Create a D1 database named `sidequest` and copy its database ID into `backend/wrangler.toml` in both the default and `dev` D1 bindings.
2. Apply the database schema with `npm run db:migrate:remote` from `backend/`.
3. Connect the repository's `main` branch to a Pages project named `sidequest`. Set the root directory to `frontend/`, build command to `npm run build`, and output directory to `dist`.
4. Connect the same repository to a Worker named `sidequest-api`. Set the root directory to `backend/`, install command to `npm ci`, and deploy command to `npx wrangler deploy`.
5. The Pages service binding in `frontend/wrangler.toml` calls `sidequest-api`. Deploy the API Worker before the first Pages build.
6. In Cloudflare Access, protect the Pages hostname and allow verified email addresses in the `mit.edu` domain. In the Worker settings, set `ACCESS_TEAM_DOMAIN` to the HTTPS team domain and `ACCESS_AUD` to the Access app's audience tag. The Worker independently verifies the signed Access JWT and checks the email domain.
7. If Cloudflare assigns a Pages hostname other than `sidequest.pages.dev`, update `APP_BASE_URL` in `backend/wrangler.toml` to the exact Pages origin and redeploy.

Access must protect the Pages hostname for production sign-in. A username typed into SideQuest is not treated as identity verification. On first verified sign-in, the Worker creates an account from the email local part or links the matching existing Kerberos username. Existing password hashes are removed when an account is linked; browser sessions are not migrated and users sign in again through Access.

## Move the existing records

The one-time export tool is isolated in `backend/migration-tools/`; the deployed API does not include the MongoDB driver. The local MongoDB source must be running before export.

1. Install the export tool with `npm ci` from `backend/migration-tools/`.
2. Keep `MONGODB_URI` pointed at the local SideQuest database in `backend/.env`.
3. Export to a private SQL file outside this repository: `npm run db:export -- "C:\\Users\\<you>\\AppData\\Local\\Temp\\sidequest-d1-import.sql"` from `backend/`.
4. Review the collection counts printed by the export. User password hashes are omitted; Mongo session records are not exported.
5. Import the file with `npx wrangler d1 execute sidequest --remote --file="C:\\Users\\<you>\\AppData\\Local\\Temp\\sidequest-d1-import.sql"` from `backend/`.
6. Delete the private SQL file after Cloudflare confirms the import. The exporter leaves the local source intact.

Do not point the app at an empty D1 database as a production cutover before the export is imported. The document encoding preserves BSON types and splits large records into D1-safe chunks. D1 limits and the document adapter's collection scans make this a small-app migration path; run on Cloudflare Free only with data comfortably inside its storage, request, row-read, and CPU quotas.

## Run locally

Use Node.js 22.12 or newer in the 22.x line.

1. In `backend/`, run `npm ci`, then `npm run db:migrate:local`, then `npm run dev`.
2. In a second terminal, run `npm ci` and `npm run dev` from `frontend/`.
3. Open `http://localhost:5174`. The Vite proxy sends `/api` to the local Worker at port 8787. Wrangler's `dev` environment uses a local `test@mit.edu` identity and local D1 only.

Local demo identity and local automatic quest approval are unavailable in the production Worker. Production accepts only a valid Access assertion for `@mit.edu`.

## Quest and payment boundaries

Quest state and review flows stay in the SideQuest database. The app's payment records reflect participant confirmations only. SideQuest does not collect, hold, transfer, or guarantee payment; requester and completer settle payment directly using their agreed method. Disputes and ratings are community records, not payment-processor decisions.
