# Changelog

Record of what was changed and why. Newest first. Each entry: what changed, why, effects, follow-ups.
Open work is tracked in [PENDING.md](PENDING.md); standing engineering rules in [DECISIONS.md](DECISIONS.md).

---

## 2026-12-17 — Step 4e (part 1 of 3): Partial revert keeps the sale; returns linked to it

`src/models/Transaction.ts`, `src/app/api/transactions/[id]/revert/route.ts`.
Decision: option A — a return is its own record linked to the sale; reports = sales − returns
([PENDING.md](PENDING.md) Step 4e). Example: T1 = Pen 3 × ₹10 + Notebook 2 × ₹50 = ₹130.

### Why
A partial revert changed the sale to `type: 'Partial Reverted'`, which no report counts → the kept part
(Pens, ₹30) vanished from sales, profit, top sellers and student expense.

### Changes
- Model: `originalTransactionId` (ref Transaction) on return records, with a partial index (only
  documents that have the field).
- Partial revert: the sale stays `type: 'Purchase'`. The `Partial Revert` record gets
  `originalTransactionId`. Several partial reverts allowed: each line limited to quantity sold − quantity
  already returned (sum of linked returns) — e.g. Notebook returned → returning it again gives
  "This item was already returned (2 of 2)".
- Full revert: unchanged (sale → `Reverted` / `Cancelled`), its `Revert` record also gets
  `originalTransactionId`. Refused once any item was returned: "Some items of this sale were already
  returned. Return the remaining items with a partial revert."
- Two returns of the same sale at the same moment: the partial revert writes the sale's `updatedAt`, so
  MongoDB sees a conflict and retries the second one with the updated "already returned" numbers.
- Old sales already marked `Partial Reverted` stay blocked from further reverts until the one-time data
  fix (part 3).

### Effects — parts 1 and 2 belong together
- Until part 2, reports count a partly returned sale at its **full** amount (₹130 instead of ₹30), because
  returns aren't subtracted yet. Don't use part 1 without part 2 on the real DB.
- Until part 3, the revert modal still offers lines that were already returned; the server refuses them
  with the message above.
- Verified: `tsc` clean; ESLint clean for both files.

---

## 2026-12-17 — Step 4d: Revert hardening

`src/app/api/transactions/[id]/revert/route.ts` (Transaction history → Revert / Partial revert).
Example used below: sale T1 to Ravi (roll 101, ID 5001, 2026-27) = Pen 3 × ₹10 (batch B1) + Notebook
2 × ₹50 (batch B7) = ₹130.

### Why
| # | Problem | Example |
|---|---|---|
| 1 | Partial refund = `totalPrice` **from the request** | Revert Notebook with an edited request `totalPrice: 1000` → Ravi got ₹1000 back instead of ₹100 |
| 2 | Batch to restore = `stockTransactionId` **from the request**, unchecked | Edited request with a Chips batch → Chips +2 that never existed, Notebook stays 2 short |
| 3 | Revert overwrote the sale's saved `rollNumber` / `id` / `year` with the student's **current** values | Ravi is roll 214 in 2027-28; reverting T1 then made T1 show roll 214 / 2027-28 |
| 5 | Sale lines looked up by product only | Pen 3 from B1 + Pen 2 from B2 → only one Pen line could be found; checks used the wrong line |
| 6 | "Already reverted" = regex search on `reason` over all transactions | No index → slower every year; redundant (a reverted sale is no longer `Purchase`) |
| 7 | `withAuth` — any role, incl. SELLER, could revert (= give money back) | With #1, a seller could add any amount to any student |

### Changes
- Refund per line from the **original line**: whole line → its saved `totalPrice`; part → `quantity ×
  original price`. Request `price` / `totalPrice` are optional and ignored ([DECISIONS.md](DECISIONS.md) D4).
- Lines matched by **product + batch**; stock restored into the **original line's batch**. Unknown
  product/batch pair → 400. The same line twice in one request counts together against the sold quantity.
- The sale's `rollNumber` / `id` / `year` are no longer changed. Only `type` / `status` are set, with
  `updateOne` filtered on `type: 'Purchase'` → two reverts at the same moment can't both succeed (409
  "Transaction has already been reverted"). The revert record copies roll/ID/year from the sale (student's
  current values only if an old sale lacks them).
- `reason` regex check removed.
- Roles: `withRole(['SUPERUSER', 'ADMIN', 'ACCOUNTANT'])` (same as top-up / deduct).
- Response unchanged; `previousBalance` now = new balance − refund (exact, from the atomic update).

### Effects
- Normal use unchanged (the modal already sent the original values). SELLER gets 403 on revert.
- Not changed here: partial reverts missing from reports → [PENDING.md](PENDING.md) Step 4e (option A).
- Verified: `tsc` clean; ESLint clean for the file.

---

## 2026-12-17 — Step 4b: Revert restores stock inside its transaction

`src/app/api/transactions/[id]/revert/route.ts` (Transaction history → Revert / Partial revert).

### Why
| Problem | Effect |
|---|---|
| `restoreStock` read the batch **without the session** and `save()`d outside the transaction | Stock was restored immediately. If the revert failed afterwards, balance and records rolled back but **stock stayed increased** (stock higher than reality) |
| Read → `+=` → `save()` | Against [DECISIONS.md](DECISIONS.md) D1 — a sale at the same moment could be overwritten (outside a transaction nothing retries) |
| Items restored in parallel (`Promise.all`) | Against D2 — once inside the session, parallel operations in one transaction aren't supported |

### Changes
- `restoreStock`: one `findOneAndUpdate` with filter `{ _id, stockType: 'Buy' }` and
  `{ $inc: { quantityLeft: +qty }, $set: { endedAt: null } }`, with the session. `endedAt` cleared as before
  (a restore always leaves stock > 0, so the batch is active again) — now in the same atomic update.
- If the update doesn't match, the batch is checked only to explain: not found (404) / not a Buy batch
  (400) — same messages as before.
- Full and partial revert: items processed one by one.
- Response and revert behaviour otherwise unchanged.

### Effects
- No visible change. A failed revert now leaves stock untouched.
- Other revert problems found (refund amount from the request, snapshot overwritten, partial reverts
  missing from reports, …) → [PENDING.md](PENDING.md) Step 4d, not changed here.
- Verified: `tsc` clean; ESLint clean for the file.

---

## 2026-12-15 — Fix: dashboard low-stock list (real quantities, price removed)

`src/app/api/dashboard/stats/route.ts`, `src/components/modals/low-stock-modal.tsx`,
`src/types/dashboard/overview.ts`, `src/types/index.ts` (Overview → low stock products, all roles).

### Why
| Problem | Effect |
|---|---|
| Stock lookup summed `quantityLeft` only where `$type` is `'Buy'`, but the field is `stockType` | Condition never true → stock always 0 → **every active product listed as low stock, with stock 0** |
| Price = `$last: '$sellingPrice'` over all the product's stock rows (Buy, Sell, Adjustment), in no defined order | Shown price could be any batch's, not the current one |

### Changes
- `$eq: ['$type', 'Buy']` → `$eq: ['$stockType', 'Buy']`.
- Price removed from the list (decision: a low-stock alert is about quantity; the price is on the POS and
  the stock report). Removed from the API (`latestPrice`, `price`), the `LowStockProduct` type (both copies)
  and the modal.

### Effects
- Stock shown = sum of `quantityLeft` of the product's Buy batches (same number the POS can sell).
- Only products at or below their `lowStockThreshold` are listed; the count on the card drops to the real
  number.
- Low stock modal: name, category, "X left" — no price.
- Verified: `tsc` clean.

---

## 2026-12-14 — Step 4: Sale stock deduction made atomic

`src/app/api/transactions/route.ts` (POS sale).

### Why
| Problem | Effect |
|---|---|
| Stock taken by read batch → subtract in code → `save()` | Against [DECISIONS.md](DECISIONS.md) D1. Inside the sale's transaction it ended up correct, but only through conflict retries |
| Cart items processed in parallel (`Promise.all`) inside one MongoDB transaction | MongoDB doesn't support parallel operations in one transaction (can fail with errors); two cart lines of the same product could plan from the same stock read |

### Changes
- New helper `takeFromBatch`: one `$inc` on `quantityLeft` with `stockType: 'Buy'` and
  `quantityLeft >= quantity` in the filter. Sets `endedAt` when the batch reaches 0 (the pre-save hook
  doesn't run for `$inc` updates).
- `deductStockByTransactionId`: uses `takeFromBatch`; reads the batch only when the update didn't match,
  to give the same messages as before (not found / not a Buy batch / insufficient stock with amounts).
- `deductStockFIFO`: reads batches (oldest first) only to plan, then `takeFromBatch` per batch. If a batch
  changed in between → 409 "Stock changed while saving the sale. Please try again." (whole sale rolled back).
- Cart items processed one by one.
- Response unchanged (`stockDeductions` with `remainingQuantity`).
- Detailed before/after and reasoning: [DECISIONS.md](DECISIONS.md) — D1 (stock example) and D2.

### Effects
- No visible change. A sale with many items is a few milliseconds slower (sequential), negligible.
- Verified: `tsc` clean; no new ESLint problems.

---

## 2026-12-14 — Step 4: Test account left out of reports and calculations

### Why
Test (`10000/10000`, `excludeFromReports: true`) is used to try the app on the real DB. Its sales and
balance were counted in sales totals, profit, top sellers and student reports.
School and School Seva stay in all reports (real money).

### Changes
- New `src/lib/api/system-account-filters.ts`:
  - `excludeFromReports` — `$nor` on the roll + ID pair of accounts with `excludeFromReports: true`.
  - `excludeAllSystemAccounts` — same for all system accounts (for student rankings).
  - Works on transactions (roll + ID saved at time of sale) and students. A future test account only needs
    `excludeFromReports: true` in `SYSTEM_ACCOUNTS`.
  - How `$nor`, spread `...` and `Object.assign` add it to queries: [DECISIONS.md](DECISIONS.md) — D3.

| API → screen | Change |
|---|---|
| `dashboard/stats` → Overview | Test out of: top sold today, total sales (this / last month), today's sold products, today's and yesterday's profit. **All system accounts** out of: low balance students, highest purchasing student today |
| `dashboard/analytics` → category/product chart | Test out |
| `dashboard/profit-loss` → P&L chart | Test out |
| `products/top-selling` → POS product order | Test out |
| `reports/sold` → Reports tab | Test out |
| `reports/student-expense` → Reports tab | Test row and its totals out |
| `balance-report` → Balance report modal | "All students": Test out. Test picked explicitly: still shown |

### Not changed (on purpose)
- Transaction history list: Test stays visible (needed to review and revert test sales).
- Stock reports (`reports/stock`, `stock-transactions/report`): physical stock — a Test sale really took
  stock. Undo test sales with revert.

### Effects
- Dashboard and report numbers no longer include Test activity. School / School Seva no longer appear in
  "low balance" (they have unlimited credit) or as "highest purchasing student".
- Verified: `tsc` clean; no new ESLint problems.

---

## 2026-12-14 — Step 5: Balance top-up / deduct safety

`src/app/api/students/[id]/balance/route.ts` (used by the Top-up and Deduct modals, Students tab).

### Why
| Problem | Effect |
|---|---|
| `withAuth` — any logged-in user, incl. SELLER | Anyone with a login could add money to any student by calling the API |
| Read balance → `$set` new balance | Lost money: a sale (`$inc`) or another top-up at the same moment was overwritten — e.g. a sale's deduction erased |
| Topup/Deduction record and balance update were 2 separate writes | A failure between them left history and balance out of sync |
| Amount `0` accepted | Empty ₹0 "Deduction" records |
| Student ID not format-checked | Bad ID → 500 instead of 404 |

### Changes
- Roles: `withRole(['SUPERUSER', 'ADMIN', 'ACCOUNTANT'])` (Students tab is already limited to these).
- One DB transaction (`session.withTransaction`, same pattern as sales): balance change + record together.
- Atomic `$inc`. Deduction for a normal student uses the filter `balance >= amount`, so the check and the
  update are one step on the latest balance. System accounts: no filter (negative allowed, Step 3).
- Amount `0` → "Amount can't be 0". Student ID must be a valid ObjectId.
- Response unchanged (`rollNumber`, `newBalance`, `action`) — modals and toasts work as before.
- "Insufficient balance" message now includes required and available amounts.
- Detailed reasoning (how `save()`/`$set` vs `$inc` work, timelines, why the transaction): see
  [DECISIONS.md](DECISIONS.md) — D1.

### Effects
- No visible change for normal use; SELLER can no longer change balances.
- Verified: `tsc` clean, ESLint clean for the file.

---

## 2026-12-12 — Step 3: System accounts (School, School Seva, Test)

### Why
- Unlimited credit was decided by **roll number only** (`WILD_ROLL_NUMBERS = [0, 1000, 10000]`). Roll 1000
  passed the normal 100–9999 range, so any student given roll 1000 could buy without balance limits.
- System account numbers (0, 1000, 10000) could be given to normal students (add, edit, bulk add, bulk
  roll assign, bulk ID assign).
- System accounts could be renumbered, deactivated or deleted, and were left in the old year when a new
  year started (POS couldn't find them).
- Editing School failed: the form sent roll `0` / standard `0`, which the student rules reject.
- A negative system account balance (normal, with unlimited credit) couldn't be topped up.

### Changes
| File | Change |
|---|---|
| `lib/config/constants.ts` | `SYSTEM_ACCOUNTS` — single list: School `0/0` std 0, School Seva `1000/1000` std 0, Test `10000/10000` std 1 (`excludeFromReports`) — all active; status `'reserved'` available for future numbers. Helpers `isSystemNumber`, `getSystemAccount` (exact roll+ID pair), `isActiveSystemAccount`. `MAX_EXPORT_ROWS` moved here. |
| `lib/constant.ts` | Removed (`WILD_ROLL_NUMBERS` replaced by `SYSTEM_ACCOUNTS`). |
| `lib/api/system-account-guards.ts` (new) | `assertNoSystemNumbers` (roll/ID can't be given to a student), `assertNotSystemAccounts` (system account can't be changed by this action). |
| `lib/api/validation-helpers.ts` | `readJsonBody` — read body once, then pick the schema. |
| `lib/validations/student.ts` | `systemAccountCreateSchema`, `systemAccountUpdateSchema`. |
| `api/transactions`, `confirmation-modal`, `shopping-cart` | Unlimited credit only for `isActiveSystemAccount` (roll **and** ID match an active account). |
| `api/students` POST | System number → only the exact config pair, status `active`, SUPERUSER only, not already existing; standard from config, year = active year. Otherwise normal rules. |
| `api/students/[id]` PATCH | System account: only name + mobile; any change to roll, ID, standard, year, active status → 400. Normal student: system numbers rejected. |
| `api/students/[id]` DELETE | System accounts can't be deleted. |
| `api/students/bulk-add` | System numbers rejected. |
| `api/students/bulk-assign-roll-number` | System accounts can't be in the batch; system roll numbers rejected; removed the standard-`0` exception (students: 1–12 only). |
| `api/students/bulk-assign-id` | System IDs rejected; system accounts keep their ID. |
| `api/consumer-year-config` POST | Active system accounts move to the new year in the same DB transaction (+ `YEAR_CHANGE` audit log). |
| `api/students/[id]/balance` | System accounts may go / stay negative (top-up of a negative balance works). |
| `edit-student-modal.tsx` | System account: note "System account: School…", roll/ID/standard/year read-only (standard as text, so `0` shows), sends only name + mobile. |
| `types/seller/pos.ts` | `Student.id` added (the API already returned it). |

### Effects
- Unlimited credit only for School, School Seva and Test — and only with the exact roll+ID pair.
- **School Seva (`1000/1000`, std 0) is active.** If it doesn't exist in the DB yet, a SUPERUSER creates it via
  Add Student with roll 1000 and ID 1000 (standard and year are set by the server).
- New system account later: add/activate it in `SYSTEM_ACCOUNTS` (label, standard, `'active'`), deploy, then
  create it the same way. `'reserved'` keeps a number free without an account.
- Checked before the change: no normal student holds 0, 1000 or 10000.
- Verified: `tsc` clean; ESLint — no new problems in changed files (3 unused-import warnings fixed).

### Follow-ups
Tracked in [PENDING.md](PENDING.md) (Step 4 — exclude Test from reports; Step 5 — balance top-up safety;
bulk tabs read-only rows for system accounts).

---

## 2026-12-11 — Dev container: locked-down sandbox where the app is developed and run

> `.devcontainer/` is **not tracked by git** — this entry is the only record of the change.
> Backup of the previous setup: `.devcontainer/backup-2026-12-11/` (see its README to roll back).

**Policy.** The container is the sandbox for Claude, editing and checks. The allowlist also covers
installing and running the app in the container (`npm install`, `npx shadcn`, `npm run dev/build`) if we
move that there later (see `node_modules` decision below). It may reach only:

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
- Note: `npm install` on Windows still runs package install scripts outside the sandbox (accepted for
  now; see `node_modules` decision).

### Changes
| File | Change |
|---|---|
| `init-firewall.sh` | Rewritten. DROP first (fail closed). `dnsmasq` resolves only the listed domains (others → NXDOMAIN) and adds their current IPs to ipsets (`allowed-domains` for 443, `allowed-mongodb` for 27017). Local MongoDB: `host.docker.internal:27017` (warning, not failure, if unavailable). Only the `dnsmasq` user may query upstream DNS. Removed: GitHub IP ranges + `api.github.com/meta` download, sentry/statsig, port 22, host `/24`, host 5432. Verification: `api.anthropic.com` and `registry.npmjs.org` must work; `example.com` and `github.com` must fail. |
| `Dockerfile` | Added `dnsmasq-base` and a `dnsmasq` system user. Removed `aggregate` (only used for GitHub ranges). |
| `devcontainer.json` | `DISABLE_AUTOUPDATER=1` (update Claude Code by rebuilding), `NEXT_TELEMETRY_DISABLED=1`, `forwardPorts: [3001]`, `git.autofetch: false` (container only — background fetch to the blocked GitHub showed repeated "Could not resolve host" errors). |

### Verified after rebuild
- `dnsmasq` running, resolver `127.0.0.1`. `example.com`, `github.com` → NXDOMAIN.
- TCP: `api.anthropic.com:443`, `registry.npmjs.org:443` connect; raw IPs (`1.1.1.1:443`, `8.8.8.8:53`,
  a GitHub IP) → `EHOSTUNREACH`.

### `node_modules` decision
- **Kept as-is: installed on Windows, on the shared `C:\` folder (9p mount).** It contains only Windows
  native binaries (`@next/swc-win32-x64-msvc`, `@img/sharp-win32-x64`).
- Considered and skipped: (a) a Docker volume for `node_modules` (fast, Linux-only copy, ~577 MB extra);
  (b) one folder with both platforms' binaries — tested in `/tmp`: works via `npm ci` in the container +
  `npm install --no-save --force` of the Windows packages (survives `npm install`, wiped by `npm ci`).
- Consequence: `npm run dev/build` run **on Windows**. In the container they fail (no Linux binaries);
  type check and lint work. If we move the app into the container later, use (a) or (b).

### Effects
- Runs in the container: Claude, editing, type check, lint, local git (commit, diff, log).
- Runs on Windows: the app (`npm run dev/build`), `npm install`, `git push/pull/fetch`, MongoDB Compass.
- If the app is later run in the container: local MongoDB needs `host.docker.internal` instead of
  `localhost` in `.env.local`; Atlas uses the same public IP as Windows.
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
- Student list query bugs (`year`, `isActive`, `includeInactive`), bulk-add `id` required (now Step 6 in
  [PENDING.md](PENDING.md)).
- Permanent accounts, constants file merge, year rollover (done in Step 3 as `SYSTEM_ACCOUNTS`).
