# Changelog

Record of what was changed and why. Newest first. Each entry: what changed, why, effects, follow-ups.

---

## 2026-12-11 — Dev container: locked-down sandbox where the app is developed and run

> `.devcontainer/` is **not tracked by git** — this entry is the only record of the change.
> Backup of the previous setup: `.devcontainer/backup-2026-12-11/` (see its README to roll back).

**Policy.** The container is the sandbox where the app is installed, developed and run (`npm install`,
`npx shadcn`, `npm run dev/build`), so package install scripts never run on Windows. It may reach only:

| Purpose | Allowed | Port |
|---|---|---|
| Claude | `anthropic.com`, `claude.ai`, `claude.com` | 443 |
| VS Code extensions + server updates | `marketplace.visualstudio.com`, `gallery.vsassets.io`, `gallerycdn.vsassets.io`, `vscode.blob.core.windows.net`, `update.code.visualstudio.com`, `vscode.download.prss.microsoft.com` | 443 |
| npm / shadcn | `registry.npmjs.org`, `ui.shadcn.com` | 443 |
| Google Fonts (`next/font/google` in `layout.tsx`) | `fonts.googleapis.com`, `fonts.gstatic.com` | 443 |
| Image upload (`api/upload-file`) | `api.cloudinary.com` | 443 |
| MongoDB Atlas | `*.mongodb.net` | 27017 |
| Local MongoDB on Windows | `host.docker.internal` | 27017 |

Everything else is blocked (GitHub, GitLab, any other site). `git push/pull/fetch` run on the Windows host.

### Why
- HTTPS `git push` worked from the container: VS Code forwards the host's git credentials and the
  firewall allowed GitHub.
- The old firewall flushed rules first and applied DROP at the end — any failure in between (e.g. the
  GitHub IP-list download) left the container **fully open**.
- SSH (port 22) and DNS were allowed to **any** server; the whole host `/24` was open.
- Domains were resolved to IPs once at startup, so CDN IP changes broke access.
- `npm install` on Windows runs package install scripts (the main supply-chain attack route) outside
  any sandbox; moving install + run into the container contains them.

### Changes
| File | Change |
|---|---|
| `init-firewall.sh` | Rewritten. DROP first (fail closed). `dnsmasq` resolves only the listed domains (others → NXDOMAIN) and adds their current IPs to ipsets (`allowed-domains` for 443, `allowed-mongodb` for 27017). Local MongoDB: `host.docker.internal:27017` (warning, not failure, if unavailable). Only the `dnsmasq` user may query upstream DNS. Removed: GitHub IP ranges + `api.github.com/meta` download, sentry/statsig, port 22, host `/24`, host 5432. Verification: `api.anthropic.com` and `registry.npmjs.org` must work; `example.com` and `github.com` must fail. |
| `Dockerfile` | Added `dnsmasq-base` and a `dnsmasq` system user. Removed `aggregate` (only used for GitHub ranges). |
| `devcontainer.json` | `DISABLE_AUTOUPDATER=1` (update Claude Code by rebuilding), `NEXT_TELEMETRY_DISABLED=1`, `forwardPorts: [3001]`. |

### Effects
- Runs in the container: Claude, `npm install`, `npx shadcn add`, `npm run dev/build`, type check, lint,
  local git. Open the app at `http://localhost:3001` in the Windows browser (port forwarded by VS Code).
- `node_modules` must be reinstalled once in the container (`npm ci`) — Windows-built native binaries
  (`@next/swc`, `sharp`) don't run on Linux.
- Local MongoDB: in `.env.local` use `host.docker.internal` instead of `localhost`.
- Atlas: the container uses the same public IP as Windows, so the existing Atlas IP access list applies.
- Runs on Windows: `git push/pull/fetch`, MongoDB Compass.
- To allow another domain: add it to `ALLOWED_DOMAINS` in `init-firewall.sh` and restart the container.
- Debug blocked lookups: `/var/log/dnsmasq-claude.log`.

---

## 2026-12-11 — Step 2: Remove unused transaction route and hook

### Removed
- `src/app/api/transactions/[id]/route.ts` — an older copy of the `POST /api/transactions` handler (and,
  until Step 1, the list GET). No frontend code called `POST /api/transactions/:id`.
- `src/hooks/use-transaction-mutations.ts` — not imported anywhere.

### Why
- The copy saved balance, stock and the transaction record **without** a MongoDB session, so a failure
  midway could deduct stock without recording the sale. The live route (`api/transactions/route.ts`) does
  all writes in one session. Nothing in the copy was missing from the live route.
- Two copies of the same logic means fixes can land in one and be missed in the other.

### Effects
- No behavior change. `POST /api/transactions/[id]/revert` is a separate file and is unaffected.
- The `.next/dev/types` cache still references the deleted route until the next `next dev` / `next build`
  regenerates it.
- Both files remain in git history if ever needed.

---

## 2026-12-10 — Step 1: Fix leftovers from `id` / `rollNumber` / `standard` String → Number

**Background.** Commit `9cae888` changed `Student.id`, `Student.rollNumber`, `Student.standard` (and the
`Transaction.id` / `Transaction.rollNumber` snapshots) from `String` to `Number`. Parts of the code still
treated them as strings, which caused runtime crashes and wrong output.

**Data check.** Counted documents still storing these fields as strings — result was **0** for all five
fields (`students.id/rollNumber/standard`, `transactions.id/rollNumber`). No data migration needed.

### Bugs fixed

| Where | Problem | Fix |
|---|---|---|
| `api/students/bulk-assign-id` | Frontend sends `id` as a number, API required a string → every ID assignment failed | Schema now `number`, integer, `> 0` |
| `api/students` (list search) | `$regex` on Number field `rollNumber` → Mongoose CastError | Name: partial match; roll number / ID: exact numeric match |
| `api/students` (list `standard` filter) | Compared a string to a Number field | Query param coerced to integer |
| `api/students/[id]` GET | Non-numeric roll number → 500 CastError | Validated as integer → clean 400 |
| `api/students/[id]` PATCH/DELETE | Shared the GET param schema | Own schema: valid Mongo ObjectId |
| `reports-tab` (student expense) | `.toLowerCase()` / `.localeCompare()` on numbers → crash on search/sort | `String(...)` for search, numeric sort |
| Reports / exports | `rollNumber \|\| "N/A"` showed roll number **0** (valid, permanent account) as "N/A" | `??` — falls back only when the value is missing |

### Cleanup

- Type annotations updated from `string` to `number` (balance-report, dashboard stats, overview types, student-expense).
- Balance-report `Year`: typed as `string` (stored as `"2026-27"`), missing value shows `"N/A"` instead of `0`.
- Student-expense report: returns `_id` (row key, unique across years) instead of `studentId`, which mixed the
  numeric `id` with a Mongo `_id` fallback. Stopped selecting the unused `id` field.
- `api/transactions/[id]/route.ts`: removed a copied GET list handler that no frontend called.
- Models: removed `trim: true` from Number fields (Mongoose ignores it on Numbers).
- `bulk-assign-id`: removed `numericOrdering` collation (only needed when roll numbers were strings).

### Effects
- No data changes. No UI changes except: roll number 0 now displays as `0`; missing Year in balance-report shows `N/A`.
- Search by roll number in student list is now exact match (e.g. `12` no longer matches `120`).

### Follow-ups (discussed, not in this step)
- `api/transactions/[id]/route.ts` still contains a copy of the transaction **POST**; no frontend calls it
  (removed in Step 2).
- Student list query bugs (`year`, `isActive`, `includeInactive`), bulk-add `id` required.
- Permanent accounts (`PERMANENT_ACCOUNTS`), constants file merge, year rollover.
