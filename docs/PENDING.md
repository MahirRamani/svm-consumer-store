# Pending work

Open items, in suggested order. When an item is done: remove it here and record it in
[CHANGELOG.md](CHANGELOG.md) (what, why, effects). Each step = one commit.

_Last updated: 2026-12-14_

---

## Next steps

### Step 4a — Login and role checks on unprotected APIs (urgent, large)
`src/proxy.ts` skips every `/api/` path, so each route must check the login itself
(`withAuth` / `withRole` from `@/lib/api/auth-helpers`). These have **no check at all** — anyone who can
reach the server can call them without logging in:

| API | Data / action |
|---|---|
| `POST /api/transactions` | **Creates sales and top-ups** (money + stock) |
| `GET /api/transactions` | Full transaction history |
| `balance-report` | Every transaction with student names, export |
| `reports/student-expense` | Every student's balance, top-ups, spending |
| `reports/sold`, `reports/stock`, `stock-transactions/report` | Revenue, stock, buying prices |
| `products/top-selling` | Top products + revenue (used by POS → SELLER must keep access) |
| `reports/categories` | Category names (no caller found — maybe remove) |

- Also: `dashboard/stats`, `dashboard/analytics`, `dashboard/profit-loss` use `withAuth` (any role, incl.
  SELLER) → decide roles for revenue/profit.
- Suggested roles: SUPERUSER, ADMIN, ACCOUNTANT; SELLER only where the POS needs it. Decide per route;
  check every screen still loads for each role.
- Related (same area, decide together):
  - Sale **price comes from the browser** (`item.price`) — the server should use the batch's selling price,
    otherwise a modified request can sell at any price.
  - `performedBy` comes from the request body — should be the logged-in user.

### Step 4b — Revert: restore stock inside the transaction (urgent, small)
`src/app/api/transactions/[id]/revert/route.ts` — `restoreStock` (~line 38)
- `StockTransaction.findById` is called **without `.session(session)`** → the stock restore is saved
  immediately, outside the revert's transaction. If the revert fails after it, balance and records roll
  back but **stock stays increased**.
- Uses read → `+=` → `save()` → change to `$inc` per [DECISIONS.md](DECISIONS.md) D1.
- Decide: when a batch with `endedAt` set gets stock back (> 0), clear `endedAt`? (The pre-save hook never
  clears it today.)

### Step 4 follow-ups
- Test sales already made on the real DB: undo with revert (restores stock + balance), after 4b.
- `dashboard/stats` low-stock list: the stock lookup checks `$type` but the field is `stockType` → current
  stock is always 0, so **every active product shows as low stock**. Fix the field name.
- Sale balance check (`transactions/route.ts`) reads the balance, then `$inc` without a filter limit. Safe
  (inside the transaction, conflicts retry) — optional: move the limit into the filter like Step 5.

### Step 6 — Student list query bugs
`src/lib/validations/student.ts` (`getStudentsQuerySchema`), `src/app/api/students/route.ts`
- `year` is parsed as a number, but years are strings (`"2026-27"`) → validate against `YEARS`.
- `isActive` uses `z.coerce.boolean` → `"false"` becomes `true`.
- `includeInactive` sent by `student-management.tsx` is ignored by the API.
- Bulk add: `id` should be required (API schema and the BulkAddTab row validation).

### Step 7 — Transaction history accuracy
- Transaction list shows the student's **current** roll number / ID; show the values **saved on the
  transaction** (at time of sale) instead; keep the student's current name.
- Add search by ID.
- `studentId` (Mongo `_id`) stays the link across years.

---

## Smaller follow-ups
- Bulk Assign Roll Number / Bulk Assign ID tabs: show system account rows read-only (server already
  rejects changes to them).
- `next.config.ts`: remove `allowedDevOrigins: ['192.168.56.1']` (not needed).
- Optional: keep `.devcontainer/` in its own small git repo (it is git-ignored here).
- Optional: running the app inside the container needs Linux `node_modules` — tested approach in
  CHANGELOG (Dev container entry, `node_modules` decision).

---

## Waiting on manual action
- Step 4 (copy DB): make a sale as Test and as a normal student → dashboard / reports / POS top sellers
  count only the normal student's sale; balance report "All students" hides Test, picking Test shows it.
  Sale stock: sell a batch down to 0 → `endedAt` set; sell more than available → error with amounts; a
  cart with 2+ items of the same product works.
- Step 5 (balance safety): test top-up, deduct, over-deduct (error), and a SELLER login (403) on the
  copy DB, then commit.
- Create **School Seva** (roll `1000`, ID `1000`) via Add Student as SUPERUSER, if it doesn't exist in
  the DB yet (standard and year are set by the server).
