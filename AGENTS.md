# Instructions for AI agents

## Git

Read [AI_GIT_WORKFLOW.md](AI_GIT_WORKFLOW.md) in full before any Git write operation (stage, commit, push, branch, merge, rebase, tag) and follow it. In short:

- Commit or push only when the user asks for it in the current task. A request to commit does not include a push.
- Use Conventional Commits in English, one coherent and verified change per commit.
- Stage explicit paths and review `git diff --cached`. Never use `git add .` or `git add -A` here.
- End Git work with the report in section 14.

Specific to this repository:

- The web apps are separate repositories in `Banklongcake-*` folders next to this one (`../Banklongcake-admin` and so on). Run Git inside the repository that owns the file.
- The working tree usually holds uncommitted work from other tasks. Leave it alone and stage only your own files.
- `Banklongcake-admin` and `Banklongcake-cDevice-UI` track `node_modules`. Do not stage changes under `node_modules`.
- Pushing to `main` of the root repository deploys the backend to the production server and runs its migrations (`.github/workflows/deploy.yml`). Say so and get explicit approval before that push.
- Scopes: `backend`, `admin`, `device-ui`, `website`, `docker`, `design-system`, `docs`.
- Never commit `.env*` files or anything in `docker/nginx/certs`.

## Working safely

- `backend-api/.env` and the root `.env*` files may point to real services. Do not run the backend with them or print their values.
- Do not edit `backend-api-oldversion`. It is the rollback copy.
- `backend-api/prisma/seed.js` deletes all data. For local development use `prisma/seed-dev.js`, which only adds what is missing.
- Database changes need a Prisma migration in `backend-api/prisma/migrations`.

## Running and checking

- Whole system: [docker/README.md](docker/README.md).
- Backend tests, in `backend-api`: set `TEST_DATABASE_URL` (a local database whose name ends in `_test`) and `TEST_REDIS_URL`, then run `npm test`. The tests erase both.
- Web apps, in each `../Banklongcake-*` folder: `npm run build`.
- Shared styles, from the root: `node design-system/sync.mjs --check`.
