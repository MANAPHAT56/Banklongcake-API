# Banklongcake Smart Vending System

A multi-part smart vending platform for a cake business. Customers can discover cakes and vending-machine locations, scan the QR code on a machine, order on their phone, and pay with PromptPay. Staff manage machines, products, and transactions through an admin dashboard.

> **Project status:** The application folders and root Git history are currently being reorganized. The development Docker stack uses the current folders; the production stack has not been verified. See [Repository status and release checklist](#repository-status-and-release-checklist) before publishing or deploying.

## Applications

| Application | Directory | Purpose |
| --- | --- | --- |
| Public website | `../Banklongcake-UI/` | Cake catalog, product details, machine locations, and availability |
| Customer ordering | `../Banklongcake-cDevice-UI/` | Page opened by the QR on a machine: choose, order, and pay on the phone |
| Admin dashboard | `../Banklongcake-admin/` | Protected tools for managing machines, products, transactions, notifications, and machine QR codes |
| Backend API | `backend-api/` | REST API, authentication, payment flows, machine integrations, and background services |
| Previous backend | `backend-api-oldversion/` | Copy of the backend before the QR-only redesign, for reference and rollback |
| Machine kiosk (retired) | `../Banklongcake-Kiosk-UI/` | Works only with `backend-api-oldversion/` |

## How the system fits together

```mermaid
flowchart LR
    Website[Public website]
    QR[Machine QR code]
    Mobile[Customer ordering page]
    Admin[Admin dashboard]
    API[Express API]
    DB[(MySQL / Prisma)]
    Redis[(Redis)]
    Stripe[Stripe]
    Machine[Machine / MQTT]
    Storage[ S3-compatible storage ]

    Website --> API
    QR --> Mobile
    Mobile --> API
    Admin --> API
    Mobile <-->|order and slot updates| API
    API --> DB
    API --> Redis
    API --> Stripe
    API --> Machine
    API --> Storage
```

The backend also includes WebSocket-based payment updates and integrations for email and operational logging. External services such as Stripe, MQTT, S3-compatible storage, Google authentication, and email require their own credentials and configuration; they are not included in this repository.

## Ordering flow

1. An admin opens a machine, selects the **QR หน้าตู้** tab, and prints the QR. It encodes `CUSTOMER_WEB_URL/m/<machine_uuid>` and stays the same when products or prices change.
2. The customer scans it, chooses a slot, and creates an order. The item is reserved for 10 minutes.
3. The customer pays the PromptPay QR shown on the phone. Stripe confirms the payment through the webhook.
4. The backend sends the open-door command over MQTT, and the page shows the result. If the command could not be sent, the customer is told not to pay again and admins get a notification.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/admin/machines/:uuid/qr` | Machine URL with PNG and SVG QR (admin) |
| GET | `/api/customer/machines/:uuid` | Machine and slots |
| POST | `/api/customer/machines/:uuid/orders` | Create an order; returns the order token |
| GET | `/api/customer/orders/current` | Order status; add `?payment=true` for the payment QR |
| POST | `/api/customer/orders/current/cancel` | Cancel an unpaid order |

Order endpoints use `Authorization: Bearer <order token>`. Live updates use the WebSocket at `/api/payments/ws`.

## Technology

- **Backend:** Node.js, Express, Prisma, MySQL
- **Web applications:** React, TypeScript/JavaScript, Vite, TanStack Router
- **Realtime and infrastructure integrations:** WebSockets, Redis, MQTT, Stripe, S3-compatible storage
- **Deployment assets:** Docker Compose and Nginx

## Local development

Use Node.js and npm versions supported by the individual application dependencies. Each application has its own `package.json`; there is no root workspace package.

### 1. Configure the backend

Create `backend-api/.env` with the required local database and service configuration. At minimum, configure the database connection, JWT secrets, CORS origins, `CUSTOMER_WEB_URL` (the public address of the customer ordering page), and any integrations you plan to use. Never put production credentials in a committed file.

```powershell
cd backend-api
npm install
npx prisma generate
npm run db:migrate:dev
npm run dev
```

The API listens on port `3000` by default. Database migrations require a reachable MySQL database. Redis, MQTT, Stripe, Google, email, and object storage features may need additional setup depending on what you are testing.

### 2. Run a web application

In a separate terminal, install dependencies and start the application you want to work on:

```powershell
cd ../Banklongcake-UI
npm install
npm run dev
```

Use the same commands from `Banklongcake-cDevice-UI` or `Banklongcake-admin` to run the other applications. Configure each app's local Vite environment variables (for example, `VITE_API_BASE_URL`; the admin also uses `VITE_WS_URL`) to point to your local backend. Do not commit local `.env` files.

### Build an application

From the relevant application directory:

```powershell
npm run build
```

The public website, customer ordering page, and admin each build independently.

## Docker

Run the whole system locally with sample data, simulated payments, and simulated machines. No `.env` file is needed:

```powershell
docker compose -f docker-compose.development.yml up --build -d
```

See [docker/README.md](docker/README.md) for ports, accounts, and what still blocks the production stack.

## Repository status and release checklist

Before presenting this repository as a clean, reproducible portfolio project:

- Reconcile the current folder migration with the root Git history. The `Banklongcake-*` application directories currently contain their own `.git` metadata; decide whether they should become ordinary folders in this repository or remain separate repositories/submodules.
- Review the pending root Git changes carefully. Do not stage or publish the current mass folder deletions and additions without confirming that the migration is intentional.
- Replace and revoke the Nginx origin certificate/private key that was committed in Git history, and remove the exposed key from repository history before making the repository public. Ignoring the file now is not sufficient to remove it from past commits.
- Update the deployment workflow to use a restricted deployment account and key-based authentication. Review the current deployment script before enabling it on a public repository.
- Validate the production stack on the server; it has only been checked locally with test values.
- Review environment templates for secrets and ensure only sanitized examples are tracked. Keep real `.env` files, API keys, passwords, and certificates out of Git.
- Add verified screenshots and a short demo only after checking that they contain no customer data, credentials, or private operational information.

## License

No license is currently specified. Add a license only after deciding how this project may be used and redistributed.
