// app/api/students/[id]/route.ts
import { z } from 'zod';
import connectDB from '@/lib/config/db';
import { Student } from '@/models';
import { withErrorHandler, successResponse, ApiError, errorResponse } from '@/lib/api/base-handler';
import { validateBody, validateParams, objectIdSchema } from '@/lib/api/validation-helpers';
import { withAuth, withRole, type AuthContext } from '@/lib/api/auth-helpers';
import { updateStudentSchema, type UpdateStudentDto } from '@/lib/validations/student';
import { ConsumerYearConfig } from '@/models';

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
  const data = await validateBody(req, updateStudentSchema);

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