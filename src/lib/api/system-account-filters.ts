import { SYSTEM_ACCOUNTS, type SystemAccount } from '@/lib/config/constants';

// MongoDB filters that leave system accounts out of reports and rankings.
// Works on both Student documents and Transaction documents: a transaction stores the
// roll number + ID the student had at the time (snapshot), so an exact pair match is reliable.

type PairExclusion = { $nor: Array<{ rollNumber: number; id: number }> } | Record<string, never>;

const excludePairs = (accounts: readonly SystemAccount[]): PairExclusion =>
  accounts.length === 0
    ? {} // `$nor: []` is invalid in MongoDB
    : { $nor: accounts.map(({ rollNumber, id }) => ({ rollNumber, id })) };

/**
 * Leaves out accounts with `excludeFromReports: true` (the Test account).
 * Spread into a `$match` / `find` filter: `{ status: 'Completed', ...excludeFromReports }`.
 */
export const excludeFromReports: PairExclusion = excludePairs(
  SYSTEM_ACCOUNTS.filter((a) => a.excludeFromReports),
);

/**
 * Leaves out every system account (active or reserved) — for student rankings such as
 * "low balance" and "highest purchase", where School / School Seva are not students.
 */
export const excludeAllSystemAccounts: PairExclusion = excludePairs(SYSTEM_ACCOUNTS);
