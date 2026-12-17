# Engineering decisions

Rules we follow in this codebase, with the reasoning, so they aren't re-debated or accidentally undone.
Newest first. Each entry: rule, why, how to apply, where it's used.

---

## D4 — The server decides money and stock from stored data, never from the request

_Decided 2026-12-17 (Step 4d, revert hardening)._

### Rule
- Amounts (refund, price, total) and which stock batch is affected are taken from **the database**
  (original sale line, stock batch), not from values the browser sends.
- The request only says **what** to do (which sale, which line, how many); the server checks it against
  stored data and computes the money.
- Fields the UI still sends for display (e.g. `price`, `totalPrice`) are accepted but ignored.

### Why
Anything in a request can be changed by the user (browser dev tools, any HTTP tool). Example: partial
revert of Notebook 2 × ₹50 — the modal sends `totalPrice: 100`; an edited request sends `1000` and, before
Step 4d, the student got ₹1000 back.

### Where it's used
| Operation | File | Status |
|---|---|---|
| Revert refund + batch | `src/app/api/transactions/[id]/revert/route.ts` | Done (Step 4d) |
| Sale price (`item.price` from the POS) | `src/app/api/transactions/route.ts` | **Not yet** — [PENDING.md](PENDING.md) Step 4a |

---

## D3 — Leave system accounts out of reports with a shared roll + ID `$nor` filter

_Decided 2026-12-14 (Step 4, Test account out of reports)._

### Rule
- Never hard-code `10000` (or any system number) in a report. Use the shared filters in
  `src/lib/api/system-account-filters.ts`:
  - `excludeFromReports` — accounts with `excludeFromReports: true` in `SYSTEM_ACCOUNTS` (Test).
  - `excludeAllSystemAccounts` — every system account (for **student** rankings: low balance, top buyer).
- Match on the **roll number AND ID pair**, not one of them.
- Works on both collections: Student (current roll/ID) and Transaction (roll/ID **saved at time of sale**).
- A future test account only needs `excludeFromReports: true` in `SYSTEM_ACCOUNTS` — no report code changes.

### How the filter works
```ts
excludeFromReports = { $nor: [ { rollNumber: 10000, id: 10000 } ] }
```
`$nor` = "match **none** of these conditions". Each condition is an object; inside an object all keys must
match together (AND). So a document is skipped only if `rollNumber` is 10000 **and** `id` is 10000.
With several accounts: `$nor: [{0/0}, {1000/1000}, {10000/10000}]` skips any document matching any pair.

If no account is flagged the helper returns `{}` — MongoDB rejects `$nor: []`, and copying `{}` adds nothing.

### Two ways it is added to a query
**Spread `...`** — when the filter is written inline (stats, analytics, profit-loss, sold, top-selling,
student-expense):
```ts
{ $match: { status: 'Completed', type: 'Purchase', createdAt: {...}, ...excludeFromReports } }
// result: { status, type, createdAt, $nor: [ { rollNumber: 10000, id: 10000 } ] }
```
Spread copies the keys of `excludeFromReports` into the **new** object being written.

**`Object.assign`** — when the filter object already exists and is built step by step (balance report):
```ts
const filter = { status: "Completed" };
filter.type = { $in: [...] };
if (studentId && studentId !== "all") {
  filter.studentId = new mongoose.Types.ObjectId(studentId); // one student picked → no exclusion
} else {
  Object.assign(filter, excludeFromReports);                 // "All students" → add $nor
}
```
`Object.assign(target, source)` copies every key/value of `source` into `target`, **changing `target` in
place** (and returning it):
- `filter` gains the `$nor` key; later lines (`filter.createdAt = …`) and `Transaction.find(filter)` see it.
- `excludeFromReports` is only read, never changed — safe to share between all routes.
- Empty source `{}` → nothing copied.
- Shallow copy: `filter.$nor` is the **same array** as `excludeFromReports.$nor`. Fine as long as nobody
  modifies it (e.g. `filter.$nor.push(...)` would change it for every route — build a new array instead).
- If both had the same key, the source's value wins (`Object.assign({a:1}, {a:2})` → `{a:2}`).
- Same result as `filter = { ...filter, ...excludeFromReports }` (that one creates a new object).

Balance report behaviour: "All students" hides Test; picking **Test** in the dropdown takes the first
branch (`studentId` only, no `$nor`), so its rows are shown — useful for reviewing test activity.

### Why the pair, and why the transaction snapshot
- A roll or ID alone could match a different record in future (e.g. after renumbering); the pair is the
  same exact-match rule used everywhere for system accounts (`getSystemAccount`).
- Transactions store the roll/ID at sale time, so Test's old sales stay excluded even across years.

### Not excluded (on purpose)
- Transaction history list — needed to review and revert test sales.
- Physical stock reports — a Test sale really took stock; undo it with revert.

### Where it's used
| API → screen | Filter |
|---|---|
| `dashboard/stats` → Overview | `excludeFromReports` on sales/profit/top sold; `excludeAllSystemAccounts` on low balance + highest purchasing student |
| `dashboard/analytics`, `dashboard/profit-loss` → charts | `excludeFromReports` |
| `products/top-selling` → POS | `excludeFromReports` |
| `reports/sold`, `reports/student-expense` → Reports tab | `excludeFromReports` |
| `balance-report` → modal | `excludeFromReports` for "All students" only |

---

## D2 — No parallel database operations inside one transaction

_Decided 2026-12-14 (Step 4, sale stock deduction)._

### Rule
Inside `session.withTransaction(...)`, run database calls **one after another** (`for … of` + `await`),
never with `Promise.all` / parallel `map(async …)`.

### Why
- MongoDB doesn't support parallel operations on one session in a transaction (Mongoose docs warn about
  it); it can fail with transaction errors.
- Logic: two cart lines of the **same product** processed in parallel both read the same batches at the
  same moment and plan to take the same units. One at a time, the second line sees stock already reduced.
- Cost: a few milliseconds per extra cart line — negligible.

### Before / after (`src/app/api/transactions/route.ts`, sale)
```ts
// Before — all cart lines at the same time, same session
const processedItems = await Promise.all(data.items.map(async (item) => { ...; return {...}; }));

// After — one line finishes before the next starts
const processedItems = [];
for (const item of data.items) {
  ...same checks and stock deduction...
  processedItems.push({...});
}
```
The logic inside the loop is unchanged; most of the diff is re-indentation.

---

## D1 — Money, stock and counters change with atomic `$inc`, never read → compute → `$set` / `save()`

_Decided 2026-12-14 (Step 5, balance top-up/deduct)._

### Rule
- Change a balance, stock quantity or any counter with an **atomic database operator**: `$inc`.
- A limit ("balance must not go below 0", "stock must not go below 0") goes **in the update filter**
  (`{ balance: { $gte: amount } }`), not in an `if` in Node.js before the write.
- When an operation writes more than one thing (e.g. balance + its history record), wrap it in
  **`session.withTransaction(...)`**.
- `student.x = value; save()` / `$set` is fine for "last write wins" fields (name, mobile), **not** for
  amounts.

### How the two approaches work

**Read → compute → write (`save()` or `$set`)**
```ts
const student = await Student.findById(id);   // ① read: Node.js gets a COPY, e.g. balance 500
const newBalance = student.balance + amount;  // ② maths in Node.js, on the copy
if (newBalance < 0) throw ...;                // ③ check in Node.js, on the copy
student.balance = newBalance;                 // ④ change the copy (memory only)
await student.save();                         // ⑤ sends: updateOne({_id}, { $set: { balance: 600 } })
```
`save()` sends a **final value** ("balance is now 600"), not a change. Between ① and ⑤ there are two
network round trips; anything that changes the balance in that gap is overwritten.

**Atomic `$inc` with a condition**
```ts
findOneAndUpdate(
  { _id: X, balance: { $gte: 400 } },   // find AND check the live value
  { $inc: { balance: -400 } },          // MongoDB does: balance = current − 400
  { new: true, session }
)                                        // returns null if the condition failed → "Insufficient balance"
```
MongoDB applies a single-document update atomically: it locks the document, checks the filter against
the **current** value, applies the change, unlocks. Nothing can happen between the check and the change.

### Why — the lost update
Balance ₹500; a top-up +100 and a sale −200 arrive at almost the same moment.

With `$set` / `save()`:
```
t1  top-up reads 500                       DB 500
t2  top-up computes 500 + 100 = 600 (Node)
t3  sale $inc −200 → 500 − 200             DB 300
t4  top-up $set 600                        DB 600   ❌ sale's −200 erased (correct: 400)
```
With `$inc`:
```
t3  sale   $inc −200 → 500 − 200           DB 300
t4  top-up $inc +100 → 300 + 100           DB 400   ✅ any order gives 400
```
The stale **check** is the same problem: balance 500, deduct 400 → the `if` passes; a ₹300 sale lands
before the write → the write sets 100 and the sale is erased (student spent more than they had). With the
`$gte` filter the deduction is refused instead, because the check runs on the live value (200).

It is rare (needs two requests within milliseconds) but silent: no error, just wrong money — exactly the
case a POS queue + an accountant topping up can hit.

### What the transaction adds
`$inc` fixes concurrent overwrites; the transaction fixes **partial writes**:
```
start transaction → read student → $inc balance → create Topup record → commit
```
- Both writes become visible together, or (on any failure) both are rolled back — history always matches
  the balance.
- If another request changes the same document during the transaction, MongoDB raises a write conflict
  and `withTransaction` retries the whole block with fresh data.

| Problem | Fixed by |
|---|---|
| Balance overwritten by a concurrent change | `$inc` (arithmetic inside MongoDB) |
| Limit checked on stale data | Condition in the same update's filter |
| History and balance out of sync after a failure | Transaction (all or nothing) |

### Why not make `save()` safe instead?
- Mongoose `optimisticConcurrency` makes `save()` fail if the document changed — but `$inc` updates
  (sales, reverts) don't bump the version key, so those changes go undetected.
- Inside a transaction MongoDB would detect the conflict and retry, so it would end up correct — but only
  via retries and extra round trips. `$inc` is correct even without a transaction, and uses one call.

### Where it's used
| Operation | File |
|---|---|
| Sale (balance −) | `src/app/api/transactions/route.ts` |
| Revert (balance +) | `src/app/api/transactions/[id]/revert/route.ts` |
| Top-up / deduct | `src/app/api/students/[id]/balance/route.ts` (fixed in Step 5; was read → `$set`) |
| Sale (stock −) | `src/app/api/transactions/route.ts` — `takeFromBatch` (fixed in Step 4; was read → `save()`) |
| Revert (stock +) | `src/app/api/transactions/[id]/revert/route.ts` — `restoreStock` (fixed in Step 4b; was read → `save()` outside the session) |

**Note — `endedAt`:** `findOneAndUpdate` / `updateOne` skip Mongoose `pre('save')` hooks. The
StockTransaction hook sets `endedAt` when `quantityLeft` reaches 0, so code that changes stock with `$inc`
must set it itself (as `takeFromBatch` does). A restore (revert) must clear it — the batch has stock again;
revert already does this explicitly. `endedAt` is only read by the stock report (POS / FIFO use
`quantityLeft > 0`), so a wrong value misreports, it doesn't block sales.

### Stock example — sale (`takeFromBatch`, Step 4)
**Before** (`deductStockByTransactionId`, same pattern in FIFO):
```ts
const stock = await StockTransaction.findById(id).session(session); // ① read copy (quantityLeft 5)
if (stock.quantityLeft < qty) throw ...;                            // ② check the copy
stock.quantityLeft -= qty;                                          // ③ 5 − 2 = 3 in Node.js
await stock.save();                                                 // ④ sends "quantityLeft = 3"
```
A change to the batch between ① and ④ would be overwritten. It was correct only because the sale runs in
a transaction (MongoDB detects the conflict, aborts and retries the whole sale).

**After:**
```ts
const updated = await StockTransaction.findOneAndUpdate(
  { _id: id, stockType: 'Buy', quantityLeft: { $gte: qty } }, // right batch AND enough left (live value)
  { $inc: { quantityLeft: -qty } },                            // MongoDB subtracts
  { new: true, session }
).select('quantityLeft endedAt').lean();                       // null → filter didn't match, nothing changed

if (updated && updated.quantityLeft === 0 && !updated.endedAt) {
  await StockTransaction.updateOne(
    { _id: id, quantityLeft: 0, endedAt: null },               // only if still empty and no date yet
    { $set: { endedAt: new Date() } },                         // replaces the pre-save hook's job
    { session }                                                // same transaction → rolls back with the sale
  );
}
```
- Normal case: **one** DB call (was read + save).
- `null` → the batch is read **only to explain** the error, so messages are unchanged: not found (404),
  not a Buy batch (400), "Insufficient stock… Required: X, Available: Y" (400).
- FIFO: batches are read oldest-first **only to plan** how much to take from each; each batch then gets
  its own atomic update. If one returns `null` (batch changed after the plan) → 409 "Stock changed while
  saving the sale. Please try again." — throwing inside `withTransaction` rolls back the whole sale
  (balance, other batches, record).
- Unchanged: balance check/deduction, the Transaction record, the response (`stockDeductions` with
  `remainingQuantity`) — POS screens need no change.
