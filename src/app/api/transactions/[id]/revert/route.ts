// app/api/transactions/[id]/revert/route.ts
import connectDB from '@/lib/config/db';
import { Transaction } from '@/models';
import { Student } from '@/models';
import { StockTransaction } from '@/models';
import { withErrorHandler, successResponse, ApiError } from '@/lib/api/base-handler';
import { withRole, type AuthContext } from '@/lib/api/auth-helpers';
import type { ITransactionItem } from '@/models/Transaction';
import mongoose from 'mongoose';
import { z } from 'zod';

// =============================================
// Validation Schemas
// =============================================
const revertItemSchema = z.object({
  productId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  stockTransactionId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  quantity: z.number().int().positive(),
  price: z.number().min(0),
  totalPrice: z.number().min(0),
});

const revertTransactionSchema = z.object({
  reason: z.string().min(1, 'Reason is required'),
  revertType: z.enum(['Full', 'Partial']),
  items: z.array(revertItemSchema).optional(), // Required for partial revert
});

type RevertTransactionDto = z.infer<typeof revertTransactionSchema>;

// =============================================
// Helper: Restore Stock
// =============================================
// One atomic `$inc` inside the revert's transaction (docs/DECISIONS.md D1): if the revert fails
// later, the stock restore rolls back with it. A restore always leaves stock > 0, so the batch
// is active again → `endedAt` cleared in the same update (the pre-save hook doesn't run here).
async function restoreStock(
  stockTransactionId: mongoose.Types.ObjectId,
  quantityToRestore: number,
  session: mongoose.ClientSession
): Promise<void> {
  const updated = await StockTransaction.findOneAndUpdate(
    { _id: stockTransactionId, stockType: 'Buy' },
    { $inc: { quantityLeft: quantityToRestore }, $set: { endedAt: null } },
    { new: true, session }
  )
    .select('_id')
    .lean();

  if (updated) return;

  // Update didn't match — read only to explain why (same messages as before)
  const exists = await StockTransaction.exists({ _id: stockTransactionId }).session(session);
  if (!exists) {
    throw new ApiError(`Stock transaction not found: ${stockTransactionId}`, 404);
  }
  throw new ApiError(`Cannot restore stock to non-Buy transaction: ${stockTransactionId}`, 400);
}

// =============================================
// POST - Revert Transaction (Full or Partial)
// =============================================
const revertTransactionHandler = async (
  req: Request,
  authContext: AuthContext,
  routeContext?: { params: Promise<{ id: string }> }
) => {
  await connectDB();

  const { id } = await routeContext!.params;

  // Validate ObjectId
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError('Invalid transaction ID', 400);
  }

  // Parse and validate request body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError('Invalid JSON in request body', 400);
  }

  const result = revertTransactionSchema.safeParse(body);

  if (!result.success) {
    const details = result.error.issues.reduce((acc, err) => {
      const path = err.path.join('.');
      acc[path] = err.message;
      return acc;
    }, {} as Record<string, string>);

    throw new ApiError('Validation failed', 400, 'VALIDATION_ERROR', details);
  }

  const data: RevertTransactionDto = result.data;

  // ✅ Start session — all DB writes are atomic
  const session = await mongoose.startSession();

  try {
    let responsePayload: unknown;

    await session.withTransaction(async () => {
      const originalTransaction = await Transaction.findById(id).session(session).lean();
      if (!originalTransaction) throw new ApiError('Transaction not found', 404);

      // Only sales can be reverted. A fully reverted sale is 'Reverted'. Partly returned sales stay
      // 'Purchase' (Step 4e); old ones marked 'Partial Reverted' are blocked until the one-time data fix.
      if (originalTransaction.type !== 'Purchase') {
        throw new ApiError('Only Purchase transactions can be reverted', 400);
      }
      if (originalTransaction.status === 'Cancelled') {
        throw new ApiError('Transaction is already cancelled', 400);
      }

      const student = await Student.findById(originalTransaction.studentId)
        .select('_id id year rollNumber')
        .session(session)
        .lean<{ _id: mongoose.Types.ObjectId; id: number; year: string; rollNumber: number }>();
      if (!student) throw new ApiError('Student not found', 404);

      const originalItems = originalTransaction.items || [];

      // A sale line = product + batch (the same product can be on 2 lines from 2 batches)
      const lineKey = (productId: unknown, stockTransactionId: unknown) =>
        `${String(productId)}:${stockTransactionId ? String(stockTransactionId) : ''}`;

      // Quantity already returned per line (earlier partial reverts linked to this sale)
      const earlierReturns = await Transaction.find({
        originalTransactionId: originalTransaction._id,
        type: 'Partial Revert',
        status: 'Completed',
      })
        .select('items')
        .session(session)
        .lean();
      const returnedQty = new Map<string, number>();
      for (const ret of earlierReturns) {
        for (const item of ret.items ?? []) {
          const key = lineKey(item.productId, item.stockTransactionId);
          returnedQty.set(key, (returnedQty.get(key) ?? 0) + item.quantity);
        }
      }

      let revertAmount = 0;
      let revertItems: ITransactionItem[] = [];

      if (data.revertType === 'Full') {
        if (earlierReturns.length > 0) {
          throw new ApiError(
            'Some items of this sale were already returned. Return the remaining items with a partial revert.',
            400
          );
        }
        revertAmount = originalTransaction.totalAmount;
        revertItems = originalItems;
      } else {
        if (!data.items || data.items.length === 0) {
          throw new ApiError('Items are required for partial revert', 400);
        }

        const originalLines = new Map(
          originalItems.map((item) => [lineKey(item.productId, item.stockTransactionId), item])
        );
        const requestedQty = new Map<string, number>();

        for (const item of data.items) {
          const key = lineKey(item.productId, item.stockTransactionId);
          const originalItem = originalLines.get(key);
          if (!originalItem) {
            throw new ApiError(
              `Product ${item.productId} with stock batch ${item.stockTransactionId} not found in original transaction`,
              400
            );
          }

          // Same line listed twice in one request counts together; earlier returns count too
          const totalQty = (requestedQty.get(key) ?? 0) + item.quantity;
          const remaining = originalItem.quantity - (returnedQty.get(key) ?? 0);
          if (totalQty > remaining) {
            throw new ApiError(
              remaining <= 0
                ? `This item was already returned (${originalItem.quantity} of ${originalItem.quantity})`
                : `Revert quantity (${totalQty}) exceeds quantity not yet returned (${remaining} of ${originalItem.quantity})`,
              400
            );
          }
          requestedQty.set(key, totalQty);

          // Refund from the ORIGINAL line's price — price / totalPrice in the request are ignored
          const totalPrice =
            item.quantity === originalItem.quantity
              ? originalItem.totalPrice
              : item.quantity * originalItem.price;
          revertAmount += totalPrice;

          revertItems.push({
            categoryId: originalItem.categoryId,
            productId: originalItem.productId,
            stockTransactionId: originalItem.stockTransactionId, // restore into the batch it was sold from
            quantity: item.quantity,
            price: originalItem.price,
            totalPrice,
          });
        }
      }

      // One item at a time — no parallel operations inside a transaction (DECISIONS.md D2)
      for (const item of revertItems) {
        if (item.stockTransactionId) {
          await restoreStock(item.stockTransactionId, item.quantity, session);
        }
      }

      // Write to the sale. The sale keeps its own rollNumber / id / year (snapshot at time of sale).
      // - Full: → 'Reverted' / 'Cancelled' (out of reports).
      // - Partial: sale stays 'Purchase' (reports = sales − returns); only updatedAt is touched so two
      //   returns at the same moment conflict and MongoDB retries the second with fresh returned qty.
      // Filter on type 'Purchase' → a sale reverted meanwhile can't be reverted again.
      const isFull = data.revertType === 'Full';
      const newType = isFull ? 'Reverted' : originalTransaction.type;
      const newStatus = isFull ? 'Cancelled' : originalTransaction.status;
      const marked = await Transaction.updateOne(
        { _id: originalTransaction._id, type: 'Purchase', status: { $ne: 'Cancelled' } },
        isFull
          ? { $set: { type: newType, status: newStatus } }
          : { $set: { updatedAt: new Date() } },
        { session, timestamps: false }
      );
      if (marked.matchedCount === 0) {
        throw new ApiError('Transaction has already been reverted', 409);
      }

      const updatedStudent = await Student.findByIdAndUpdate(
        originalTransaction.studentId,
        { $inc: { balance: revertAmount } },
        { new: true, runValidators: true, session }
      );

      // Revert record copies who bought it from the sale; student's current values only if an old
      // sale is missing them
      const revertTransaction = await Transaction.create(
        [{
          studentId: originalTransaction.studentId,
          id: originalTransaction.id ?? student.id,
          year: originalTransaction.year ?? student.year,
          rollNumber: originalTransaction.rollNumber ?? student.rollNumber,
          items: revertItems,
          totalAmount: revertAmount,
          status: 'Completed',
          type: data.revertType === 'Full' ? 'Revert' : 'Partial Revert',
          reason: `${data.revertType === 'Full' ? 'Full' : 'Partial'} revert of transaction ${id}: ${data.reason}`,
          performedBy: authContext.user.id,
          originalTransactionId: originalTransaction._id,
        }],
        { session }  // create() with session needs array form
      );

      responsePayload = {
        revertTransaction: revertTransaction[0],
        originalTransaction: {
          id: originalTransaction._id,
          status: newStatus,
          type: newType,
        },
        student: {
          id: updatedStudent?._id,
          name: updatedStudent?.name,
          rollNumber: updatedStudent?.rollNumber,
          previousBalance: (updatedStudent?.balance ?? 0) - revertAmount,
          newBalance: updatedStudent?.balance,
          amountRestored: revertAmount,
        },
        summary: {
          revertType: data.revertType,
          totalItemsReverted: revertItems.length,
          totalAmountRestored: revertAmount,
        },
      };
    });

    return successResponse(
      responsePayload,
      201,
      `Transaction ${data.revertType === 'Full' ? 'fully' : 'partially'} reverted successfully`
    );
  } finally {
    await session.endSession();  // ✅ always clean up
  }
};
// =============================================
// Export Route
// =============================================
// Revert = money back to the student → same roles as top-up / deduct
export const POST = withErrorHandler(
  withRole(['SUPERUSER', 'ADMIN', 'ACCOUNTANT'])(revertTransactionHandler)
);
