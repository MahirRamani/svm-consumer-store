const STANDARDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const YEARS = [
  "2026-27",
  "2027-28",
  "2028-29",
  "2029-30",
  "2030-31",
  "2031-32",
  "2032-33",
  "2033-34",
];
const MAX_EXPORT_ROWS = 50_000;

// ─── System accounts ──────────────────────────────────────────────────────────
// Permanent non-student accounts (roll number + ID pair never changes).
// - Their roll numbers and IDs are never given to a normal student.
// - `active`: exists in the DB, unlimited credit, locked (only name + mobile editable,
//   no delete), moved to the new year automatically.
// - `reserved`: number kept free for a future account. To use it: set status to
//   'active' (+ label/standard), deploy, then a SUPERUSER creates it via Add Student.
// - `excludeFromReports`: for the Test account (applied to reports in a later step).

type SystemAccountStatus = "active" | "reserved";

interface SystemAccount {
  rollNumber: number;
  id: number;
  standard: number;
  label: string;
  status: SystemAccountStatus;
  excludeFromReports: boolean;
}

const SYSTEM_ACCOUNTS: readonly SystemAccount[] = [
  {
    rollNumber: 0,
    id: 0,
    standard: 0,
    label: "School",
    status: "active",
    excludeFromReports: false,
  },
  {
    rollNumber: 1000,
    id: 1000,
    standard: 0,
    label: "School Seva",
    status: "active",
    excludeFromReports: false,
  },
  {
    rollNumber: 10000,
    id: 10000,
    standard: 1,
    label: "Test",
    status: "active",
    excludeFromReports: true,
  },
];

const SYSTEM_NUMBERS = new Set(
  SYSTEM_ACCOUNTS.flatMap((a) => [a.rollNumber, a.id]),
);

/** True if the number (roll number or ID) belongs to a system account (active or reserved). */
const isSystemNumber = (n: number | null | undefined): boolean =>
  n !== null && n !== undefined && SYSTEM_NUMBERS.has(n);

/** The system account whose roll number AND ID both match, else null. */
const getSystemAccount = (s: {
  rollNumber?: number | null;
  id?: number | null;
}): SystemAccount | null =>
  SYSTEM_ACCOUNTS.find((a) => a.rollNumber === s.rollNumber && a.id === s.id) ??
  null;

/** Exact roll+ID match with an `active` system account (unlimited credit, locked). */
const isActiveSystemAccount = (s: {
  rollNumber?: number | null;
  id?: number | null;
}): boolean => getSystemAccount(s)?.status === "active";

export {
  STANDARDS,
  YEARS,
  MAX_EXPORT_ROWS,
  SYSTEM_ACCOUNTS,
  isSystemNumber,
  getSystemAccount,
  isActiveSystemAccount,
};
export type { SystemAccount, SystemAccountStatus };
