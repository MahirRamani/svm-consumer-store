# Engineering decisions

Rules we follow in this codebase, with the reasoning, so they aren't re-debated or accidentally undone.
Newest first. Each entry: rule, why, how to apply, where it's used.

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
| Stock quantities | To be checked — see [PENDING.md](PENDING.md) |
