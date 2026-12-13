import { z } from 'zod';
import mongoose from 'mongoose';
import connectDB from '@/lib/config/db';
import { ConsumerYearConfig, Student, AuditLog } from '@/models';
import { SYSTEM_ACCOUNTS } from '@/lib/config/constants';
import { withErrorHandler, successResponse, ApiError } from '@/lib/api/base-handler';
import { validateBody } from '@/lib/api/validation-helpers';
import { withRole, type AuthContext } from '@/lib/api/auth-helpers';

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface ConsumerYearConfigLean {
  _id: mongoose.Types.ObjectId;
  consumerYear: string;
  yearStartDate: Date;
  yearEndDate: Date;
  isActive: boolean;
  createdAt: Date;
}

// ─── GET — active year + full history ────────────────────────────────────────

const getConsumerYearConfigHandler = async (_req: Request) => {
  await connectDB();

  const [activeYear, history] = await Promise.all([
    ConsumerYearConfig.findOne({ isActive: true })
      .select('consumerYear yearStartDate yearEndDate isActive')
      .lean<ConsumerYearConfigLean | null>(),

    ConsumerYearConfig.find()
      .select('consumerYear yearStartDate yearEndDate isActive createdAt')
      .sort({ createdAt: -1 })
      .lean<ConsumerYearConfigLean[]>(),
  ]);

  return successResponse({ activeYear, history });
};

// ─── POST — start new year (deactivates old, creates new) ────────────────────

const yearConfigSchema = z.object({
  consumerYear: z.string().trim().min(1, 'Academic year is required'),
  yearStartDate: z.string().min(1, 'Start date is required'),
  yearEndDate: z.string().min(1, 'End date is required'),
});

const saveConsumerYearConfigHandler = async (req: Request, authContext: AuthContext) => {
  await connectDB();

  const { consumerYear, yearStartDate, yearEndDate } = await validateBody(req, yearConfigSchema);

  // Prevent duplicate year name
  const duplicate = await ConsumerYearConfig.findOne({ consumerYear }).lean<{ isActive: boolean } | null>();
  if (duplicate) {
    throw new ApiError(
      `Year "${consumerYear}" already exists. Use a different name.`,
      409
    );
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    // Mark current active year as inactive (keep the record)
    await ConsumerYearConfig.findOneAndUpdate(
      { isActive: true },
      { $set: { isActive: false } },
      { session }
    );

    // Create new active year as a fresh document
    await ConsumerYearConfig.create(
      [
        {
          consumerYear,
          yearStartDate: new Date(yearStartDate),
          yearEndDate: new Date(yearEndDate),
          isActive: true,
          createdBy: authContext.user.id,
        },
      ],
      { session }
    );

    // ── Move active system accounts (School, Test, …) into the new year ──────
    // Students move via Bulk Assign Roll Number; system accounts are locked there,
    // so they move here — otherwise the POS can't find them in the new year.
    const systemPairs = SYSTEM_ACCOUNTS
      .filter((a) => a.status === 'active')
      .map((a) => ({ rollNumber: a.rollNumber, id: a.id }));

    const systemStudents = systemPairs.length
      ? await Student.find({ $or: systemPairs })
          .select('_id year isActive')
          .session(session)
          .lean<{ _id: mongoose.Types.ObjectId; year: string; isActive: boolean }[]>()
      : [];

    if (systemStudents.length > 0) {
      await Student.updateMany(
        { _id: { $in: systemStudents.map((s) => s._id) } },
        { $set: { year: consumerYear, isActive: true } },
        { session }
      );

      await AuditLog.insertMany(
        systemStudents.map((s) => ({
          action: 'YEAR_CHANGE',
          entity: 'Student',
          entityId: s._id,
          before: { year: s.year, isActive: s.isActive },
          after: { year: consumerYear, isActive: true },
          performedBy: authContext.user.id,
          year: consumerYear,
          reason: `System account moved to ${consumerYear} on year start`,
        })),
        { session }
      );
    }

    await session.commitTransaction();

    return successResponse(
      { consumerYear, systemAccountsMoved: systemStudents.length },
      200,
      `Academic year ${consumerYear} started.`
    );
  } catch (err: unknown) {
    await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }
};

export const GET = withErrorHandler(withRole(['SUPERUSER', 'ADMIN'])(getConsumerYearConfigHandler));
export const POST = withErrorHandler(withRole(['SUPERUSER', 'ADMIN'])(saveConsumerYearConfigHandler));