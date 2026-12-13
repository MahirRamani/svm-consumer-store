// app/api/students/route.ts
import connectDB from '@/lib/config/db';
import { Student, ConsumerYearConfig } from '@/models';
import { withErrorHandler, successResponse, paginatedResponse, ApiError } from '@/lib/api/base-handler';
import { readJsonBody, validateQuery } from '@/lib/api/validation-helpers';
import { withRole, type AuthContext } from '@/lib/api/auth-helpers';
import {
  createStudentSchema,
  getStudentsQuerySchema,
  systemAccountCreateSchema,
} from '@/lib/validations/student';
import { SYSTEM_ACCOUNTS, isSystemNumber } from '@/lib/config/constants';
import type { FilterQuery } from 'mongoose';
import { IStudent } from '@/models/Student';

// =============================================
// GET - List Students
// =============================================
const getStudentsHandler = async (req: Request) => {
  await connectDB();

  const query = validateQuery(req, getStudentsQuerySchema);
  const { page, limit, sortBy, sortOrder, search, standard, year, isActive } = query;

  // Build filter with proper typing
  const filter: FilterQuery<IStudent> = {};
  if (standard) {
    filter.standard = standard;
  }
  if (year) {
    filter.year = year;
  }
  if (isActive !== undefined) {
    filter.isActive = isActive;
  }
  if (search) {
    const trimmedSearch = search.trim();
    const searchAsInt = Number(trimmedSearch);
    // rollNumber / id are Numbers — $regex can't be used on them, match exactly instead
    filter.$or = [
      { name: { $regex: trimmedSearch, $options: 'i' } },
      ...(Number.isInteger(searchAsInt) && trimmedSearch !== ''
        ? [{ rollNumber: searchAsInt }, { id: searchAsInt }]
        : []),
    ];
  }

  const skip = (page - 1) * limit;
  const sort: Record<string, 1 | -1> = {
    [sortBy]: sortOrder === 'desc' ? -1 : 1,
  };

  const [students, totalCount] = await Promise.all([
    Student.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Student.countDocuments(filter),
  ]);

  return paginatedResponse('students', students, { page, limit, totalCount });
};

// =============================================
// POST - Create Student
// =============================================
const isSystemNumberValue = (n: unknown): n is number => typeof n === 'number' && isSystemNumber(n);

const createStudentHandler = async (req: Request, authContext: AuthContext) => {
  await connectDB();

  const body = await readJsonBody(req);
  const { rollNumber, id } = (body ?? {}) as { rollNumber?: unknown; id?: unknown };

  // ── System account (roll or ID from SYSTEM_ACCOUNTS) ──────────────────────
  if (isSystemNumberValue(rollNumber) || isSystemNumberValue(id)) {
    const account = SYSTEM_ACCOUNTS.find((a) => a.rollNumber === rollNumber);

    if (!account || account.id !== id) {
      throw new ApiError(
        `Roll number / ID ${[rollNumber, id].filter(isSystemNumberValue).join(', ')} is reserved for system accounts and can't be given to a student.`,
        400
      );
    }
    if (account.status !== 'active') {
      throw new ApiError(
        `Roll number ${account.rollNumber} is reserved for a future system account. Activate it in SYSTEM_ACCOUNTS first.`,
        400
      );
    }
    if (authContext.user.role !== 'SUPERUSER') {
      throw new ApiError('Only a SUPERUSER can create system accounts.', 403);
    }

    const data = systemAccountCreateSchema.parse(body);

    const existing = await Student.exists({ rollNumber: account.rollNumber, id: account.id });
    if (existing) {
      throw new ApiError(`System account ${account.label} already exists.`, 409);
    }

    const activeYear = await ConsumerYearConfig.findOne({ isActive: true })
      .select('consumerYear')
      .lean<{ consumerYear: string } | null>();
    if (!activeYear) {
      throw new ApiError('No active academic year found. Please create a new year first.', 400);
    }

    const student = await Student.create({
      ...data,
      standard: account.standard,
      year: activeYear.consumerYear,
      isActive: true,
    });

    return successResponse(student.toObject(), 201, `System account ${account.label} created successfully`);
  }

  // ── Normal student ─────────────────────────────────────────────────────────
  const data = createStudentSchema.parse(body);
  const student = await Student.create(data);

  return successResponse(student.toObject(), 201, 'Student created successfully');
};

// =============================================
// Export Routes
// =============================================
export const GET = withErrorHandler(withRole(['SUPERUSER', 'ACCOUNTANT', 'ADMIN'])(getStudentsHandler));
export const POST = withErrorHandler(withRole(['SUPERUSER', 'ACCOUNTANT', 'ADMIN'])(createStudentHandler));