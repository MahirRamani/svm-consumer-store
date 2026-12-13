import { ApiError } from '@/lib/api/base-handler';
import { getSystemAccount, isSystemNumber } from '@/lib/config/constants';

// Server-side guards for system accounts (see SYSTEM_ACCOUNTS in lib/config/constants.ts).

type NumberPair = { rollNumber?: number | null; id?: number | null };

/** Throws 400 if any roll number or ID belongs to a system account (active or reserved). */
export const assertNoSystemNumbers = (entries: NumberPair[]): void => {
  const rolls = [...new Set(entries.map((e) => e.rollNumber).filter(isSystemNumber))];
  const ids = [...new Set(entries.map((e) => e.id).filter(isSystemNumber))];

  const parts = [
    ...(rolls.length ? [`Roll number ${rolls.join(', ')}`] : []),
    ...(ids.length ? [`ID ${ids.join(', ')}`] : []),
  ];

  if (parts.length > 0) {
    const verb = rolls.length + ids.length > 1 ? 'are' : 'is';
    throw new ApiError(
      `${parts.join(' and ')} ${verb} reserved for system accounts and can't be given to a student.`,
      400
    );
  }
};

/** Throws 400 if any of these existing students is a system account (exact roll+ID pair). */
export const assertNotSystemAccounts = (
  students: (NumberPair & { name?: string })[],
  action: string
): void => {
  const labels = students
    .map((s) => getSystemAccount(s)?.label)
    .filter((l): l is string => Boolean(l));

  if (labels.length > 0) {
    const unique = [...new Set(labels)];
    throw new ApiError(
      `${unique.join(', ')} ${unique.length > 1 ? 'are system accounts' : 'is a system account'} — ${action}.`,
      400
    );
  }
};
