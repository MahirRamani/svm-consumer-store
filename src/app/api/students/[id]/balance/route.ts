// app/api/students/[id]/balance/route.ts
import { z } from 'zod';
import mongoose from 'mongoose';
import connectDB from '@/lib/config/db';
import { Student } from '@/models';
import { Transaction } from '@/models';
import { withErrorHandler, successResponse, ApiError } from '@/lib/api/base-handler';
import { validateBody, validateParams, objectIdSchema } from '@/lib/api/validation-helpers';
import { withRole, type AuthContext } from '@/lib/api/auth-helpers';
import { isActiveSystemAccount } from '@/lib/config/constants';

type RouteContext = { params: Promise<{ id: string }> };

const idParamsSchema = z.object({ id: objectIdSchema });

const balanceUpdateSchema = z.object({
  amount: z.number().int().min(-100000).max(100000)
    .refine((n) => n !== 0, { error: "Amount can't be 0" }),
  reason: z.string().min(1).max(200),
});

interface StudentLean {
  _id: mongoose.Types.ObjectId;
  id: number;
  rollNumber: number;
  year: string;
  balance: number;
}

// =============================================
// PATCH - Top up (amount > 0) or deduct (amount < 0)
// =============================================
// One DB transaction: the balance change and its Topup/Deduction record are saved together or not at all.
// The balance is changed with an atomic $inc (never read-then-$set), so a sale or another top-up running
// at the same moment can't be overwritten.
const updateBalanceHandler = async (
  req: Request,
  authContext: AuthContext,
  routeContext?: RouteContext
) => {
  await connectDB();

  const { id } = validateParams(await routeContext!.params, idParamsSchema);
  const { amount, reason } = await validateBody(req, balanceUpdateSchema);

  const type = amount > 0 ? 'Topup' : 'Deduction';

  const session = await mongoose.startSession();
  try {
    const result = await session.withTransaction(async () => {
      const student = await Student.findById(id)
        .select('_id id rollNumber year balance')
        .session(session)
        .lean<StudentLean | null>();

      if (!student) {
        throw new ApiError('Student not found', 404);
      }

      // Deduction must not take a normal student below 0 — checked in the same atomic update.
      // System accounts (unlimited credit) may go / stay negative; top-ups are never blocked.
      const mustStayNonNegative = amount < 0 && !isActiveSystemAccount(student);
      const filter = mustStayNonNegative
        ? { _id: student._id, balance: { $gte: -amount } }
        : { _id: student._id };

      const updated = await Student.findOneAndUpdate(
        filter,
        { $inc: { balance: amount } },
        { new: true, session }
      )
        .select('balance')
        .lean<{ balance: number } | null>();

      if (!updated) {
        throw new ApiError(
          `Insufficient balance. Required: ₹${Math.abs(amount)}, Available: ₹${student.balance}`,
          400
        );
      }

      await Transaction.create(
        [
          {
            studentId: student._id,
            year: student.year,
            id: student.id,
            rollNumber: student.rollNumber,
            items: [], // No items for topup/deduction
            totalAmount: Math.abs(amount), // Always positive in transaction record
            status: 'Completed',
            type,
            reason,
            performedBy: authContext.user?.id,
          },
        ],
        { session }
      );

      return { rollNumber: student.rollNumber, newBalance: updated.balance };
    });

    return successResponse(
      {
        rollNumber: result.rollNumber,
        newBalance: result.newBalance,
        action: type === 'Topup' ? 'added to' : 'deducted from',
      },
      200,
      `Balance ${type.toLowerCase()} successful`
    );
  } finally {
    await session.endSession();
  }
};

export const PATCH = withErrorHandler(withRole(['SUPERUSER', 'ADMIN', 'ACCOUNTANT'])(updateBalanceHandler));
