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

### Step 4e — Partial reverts counted in reports (decided: option A; details to confirm)
Today a partly reverted sale becomes `type: 'Partial Reverted'` (full original `totalAmount`) and sales
reports count only `type: 'Purchase'` → **the kept part of the sale vanishes** from sales, profit, top
sellers, sold report, student expense.

Example: sale T1 = Pen 3 × ₹10 + Notebook 2 × ₹50 = ₹130; Notebook line reverted (₹100).
Reports show ₹0 / 0 pens for T1; correct is ₹30 / 3 pens.

**Decision (2026-12-17): option A** — the sale stays `Purchase`; the return is its own record linked to it;
reports = sales − returns (₹130 − ₹100 = ₹30).

Details confirmed 2026-12-17. Progress: **part 1 done** (model + revert); part 2 = reports; part 3 =
history/modal + one-time data fix.
- `Transaction.originalTransactionId` (indexed) on `Partial Revert` records → link to the sale.
- Partial revert: sale stays `type: 'Purchase'`. Several partial reverts allowed, each line limited to
  quantity sold − quantity already returned (sum of linked returns).
- Full revert: unchanged (sale → `Reverted` / `Cancelled`, out of reports), allowed only while nothing
  was returned yet; after partial returns, return the rest with another partial revert.
- Reports subtract `Partial Revert` lines/amounts: dashboard stats (sales, top sold, today's sold,
  profit), analytics, profit-loss, top-selling, sold, student-expense.
- Transaction history: show "Partly returned" on the sale; revert modal shows remaining quantity per line.
- One-time data fix: existing `Partial Reverted` sales → `Purchase`, and set `originalTransactionId` on
  their `Partial Revert` records (sale ID is in the `reason` text).

### Step 4 follow-ups
- Test sales already made on the real DB: undo with revert (restores stock + balance) — safe now (4b done).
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
- Step 4b (copy DB): sell a batch down to 0, then full revert → stock back, `endedAt` empty, balance back.
  Partial revert of one item → only that quantity back. Revert the same sale again → error.
- Step 4d (copy DB): partial revert refunds the line's original amount; history still shows the sale's
  original roll/ID; SELLER login → revert gives 403. If any SELLER user has the Transactions tab and is
  expected to revert, tell me (roles can be changed).
- Step 5 (balance safety): test top-up, deduct, over-deduct (error), and a SELLER login (403) on the
  copy DB, then commit.
- Create **School Seva** (roll `1000`, ID `1000`) via Add Student as SUPERUSER, if it doesn't exist in
  the DB yet (standard and year are set by the server).
