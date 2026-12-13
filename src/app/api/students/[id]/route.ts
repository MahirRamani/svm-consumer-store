// app/api/students/[id]/route.ts
import { z } from 'zod';
import connectDB from '@/lib/config/db';
import { Student } from '@/models';
import { withErrorHandler, successResponse, ApiError, errorResponse } from '@/lib/api/base-handler';
import { readJsonBody, validateParams, objectIdSchema } from '@/lib/api/validation-helpers';
import { withRole, type AuthContext } from '@/lib/api/auth-helpers';
import {
  updateStudentSchema,
  systemAccountUpdateSchema,
  type UpdateStudentDto,
} from '@/lib/validations/student';
import { ConsumerYearConfig } from '@/models';
import { getSystemAccount } from '@/lib/config/constants';
import { assertNoSystemNumbers, assertNotSystemAccounts } from '@/lib/api/system-account-guards';

type RouteContext = { params: Promise<{ id: string }> };

// GET looks up by rollNumber (a Number); PATCH/DELETE use the Mongo _id
const rollNumberParamsSchema = z.object({
  id: z.coerce.number().int('Roll number must be a number'),
});
const idParamsSchema = z.object({ id: objectIdSchema });

interface ConsumerYearConfigLean {
  consumerYear: string;
  isActive: boolean;
}

interface LockedFieldsLean {
  rollNumber: number;
  id: number;
  standard: number;
  year: string;
  isActive: boolean;
}

// Fields a system account can't change (only name + mobile are editable)
const LOCKED_FIELDS = ['rollNumber', 'id', 'standard', 'year', 'isActive'] as const;
const LOCKED_FIELD_LABELS: Record<(typeof LOCKED_FIELDS)[number], string> = {
  rollNumber: 'roll number',
  id: 'ID',
  standard: 'standard',
  year: 'year',
  isActive: 'active status',
};

// =============================================
// GET - Single Student
// =============================================
const getStudentHandler = async (
  req: Request,
  authContext: AuthContext,
  routeContext?: RouteContext
) => {
  await connectDB();

  const { id } = validateParams(await routeContext!.params, rollNumberParamsSchema);

  const consumerYearConfig = await ConsumerYearConfig.findOne({ isActive: true })
    .select('consumerYear isActive')
    .lean<ConsumerYearConfigLean | null>();

  // const student = await Student.findById(id).lean();
  const student = await Student.findOne({ rollNumber: id, year: consumerYearConfig?.consumerYear, isActive: true }).lean();

  if (!student) {
    // return Response.json(
    //   { message: 'Student not found' },
    //   { status: 404 }
    // );
    return errorResponse('Student not founddd', 404);
    // throw new ApiError('Student not found', 404);
  }

  return successResponse(student);
};

// =============================================
// PATCH - Update Student
// =============================================
const updateStudentHandler = async (
  req: Request,
  authContext: AuthContext,
  routeContext?: RouteContext
) => {
  await connectDB();

  const { id } = validateParams(await routeContext!.params, idParamsSchema);
  const body = await readJsonBody(req);

  const existing = await Student.findById(id)
    .select('rollNumber id standard year isActive')
    .lean<LockedFieldsLean | null>();

  if (!existing) {
    throw new ApiError('Student not found', 404);
  }

  const account = getSystemAccount(existing);
  let data: UpdateStudentDto;

  if (account) {
    // System account: only name + mobile may change; locked fields must be unchanged
    const parsed = systemAccountUpdateSchema.parse(body);
    for (const field of LOCKED_FIELDS) {
      const value = parsed[field];
      if (value !== undefined && value !== existing[field]) {
        throw new ApiError(
          `${account.label} is a system account — ${LOCKED_FIELD_LABELS[field]} can't be changed.`,
          400
        );
      }
    }
    data = {
      ...(parsed.name !== undefined && { name: parsed.name }),
      ...(parsed.mobileNo !== undefined && { mobileNo: parsed.mobileNo }),
    };
  } else {
    data = updateStudentSchema.parse(body);
    assertNoSystemNumbers([{ rollNumber: data.rollNumber, id: data.id }]);
  }

  const student = await Student.findByIdAndUpdate(id, data, {
    new: true,
    runValidators: true, context: 'query'
  });

  if (!student) {
    throw new ApiError('Student not found', 404);
  }

  return successResponse(student.toObject(), 200, 'Student updated successfully');
};

// =============================================
// DELETE - Delete Student
// =============================================
const deleteStudentHandler = async (
  req: Request,
  authContext: AuthContext,
  routeContext?: RouteContext
) => {
  await connectDB();

  const { id } = validateParams(await routeContext!.params, idParamsSchema);

  const existing = await Student.findById(id).select('rollNumber id').lean<LockedFieldsLean | null>();
  if (existing) {
    assertNotSystemAccounts([existing], "it can't be deleted");
  }

  const result = await Student.findByIdAndDelete(id);

  if (!result) {
    throw new ApiError('Student not found', 404);
  }

  return successResponse(null, 200, 'Student deleted successfully');
};

// =============================================
// Export Routes
// =============================================
export const GET = withErrorHandler(withRole(['SUPERUSER', 'ACCOUNTANT', 'ADMIN', 'SELLER'])(getStudentHandler));
export const PATCH = withErrorHandler(withRole(['SUPERUSER', 'ACCOUNTANT', 'ADMIN'])(updateStudentHandler));
export const DELETE = withErrorHandler(withRole(['SUPERUSER'])(deleteStudentHandler));