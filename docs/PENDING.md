# Pending work

Open items, in suggested order. When an item is done: remove it here and record it in
[CHANGELOG.md](CHANGELOG.md) (what, why, effects). Each step = one commit.

_Last updated: 2026-12-14_

---

## Next steps

### Step 4 — Exclude the Test account from reports and calculations
`SYSTEM_ACCOUNTS` entry Test (`10000/10000`) has `excludeFromReports: true` (not applied yet).
- First list every route and screen that sums money or stock (balance report, student expense,
  dashboard stats, reports, exports, …); decide each one; then change one by one and test on the
  copy DB.
- School and School Seva stay in reports.
- While listing stock routes: check every stock quantity change follows [DECISIONS.md](DECISIONS.md) D1
  (atomic `$inc`, limit in the filter, transaction when several writes) — fix any read → `$set`.
- Test sales made on the real DB: undo with the existing revert (restores stock + balance).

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
- Step 5 (balance safety): test top-up, deduct, over-deduct (error), and a SELLER login (403) on the
  copy DB, then commit.
- Create **School Seva** (roll `1000`, ID `1000`) via Add Student as SUPERUSER, if it doesn't exist in
  the DB yet (standard and year are set by the server).
