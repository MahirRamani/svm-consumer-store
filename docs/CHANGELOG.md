# Changelog

Record of what was changed and why. Newest first. Each entry: what changed, why, effects, follow-ups.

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
