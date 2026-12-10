// app/api/transactions/route.ts
import connectDB from '@/lib/config/db';
import { Transaction } from '@/models';
import { Student } from '@/models';
import { Product } from '@/models';
import { StockTransaction } from '@/models';
import { withErrorHandler, successResponse, ApiError } from '@/lib/api/base-handler';
import mongoose from 'mongoose';
import { z } from 'zod';
import { WILD_ROLL_NUMBERS } from '@/lib/constant';

// =============================================
// Validation Schemas
// =============================================
const transactionItemSchema = z.object({
  categoryId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  productId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  stockTransactionId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  quantity: z.number().int().positive(),
  price: z.number().min(0),
});

const createPurchaseTransactionSchema = z.object({
  studentId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  performedBy: z.string().regex(/^[0-9a-fA-F]{24}$/),
  type: z.literal('Purchase').default('Purchase'),
  items: z.array(transactionItemSchema).min(1),
});

const createTopupTransactionSchema = z.object({
  studentId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  performedBy: z.string().regex(/^[0-9a-fA-F]{24}$/),
  type: z.literal('Topup'),
  totalAmount: z.number().positive(),
  reason: z.string(),
});

const createDeductionTransactionSchema = z.object({
  studentId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  userId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  performedBy: z.string().regex(/^[0-9a-fA-F]{24}$/),
  type: z.literal('Deduction'),
  totalAmount: z.number().positive(),
  reason: z.string().min(1),
});

type CreatePurchaseDto = z.infer<typeof createPurchaseTransactionSchema>;
type CreateTopupDto = z.infer<typeof createTopupTransactionSchema>;
type CreateDeductionDto = z.infer<typeof createDeductionTransactionSchema>;

// =============================================
// Helper: Validate Body (accepts already-parsed body)
// =============================================
function validateParsedBody<T extends z.ZodType>(
  body: unknown,
  schema: T
): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const details = result.error.issues.reduce((acc, err) => {
      const path = err.path.join('.');
      acc[path] = err.message;
      return acc;
    }, {} as Record<string, string>);

    throw new ApiError('Validation failed', 400, 'VALIDATION_ERROR', details);
  }
  return result.data;
}

// =============================================
// Helper: Deduct Stock by Transaction ID
// =============================================
async function deductStockByTransactionId(
  stockTransactionId: mongoose.Types.ObjectId,
  quantityToDeduct: number
): Promise<{
  stockTransactionId: mongoose.Types.ObjectId;
  deductedQuantity: number;
  remainingQuantity: number;
}> {
  const stockTransaction = await StockTransaction.findById(stockTransactionId);

  if (!stockTransaction) {
    throw new ApiError(`Stock transaction not found: ${stockTransactionId}`, 404);
  }

  if (stockTransaction.stockType !== 'Buy') {
    throw new ApiError(`Stock transaction ${stockTransactionId} is not a Buy transaction`, 400);
  }

  const availableQuantity = stockTransaction.quantityLeft || 0;
  if (availableQuantity < quantityToDeduct) {
    throw new ApiError(
      `Insufficient stock in transaction ${stockTransactionId}. Required: ${quantityToDeduct}, Available: ${availableQuantity}`,
      400
    );
  }

  // //NOTE - Old (X endAt)
  // const updatedStock = await StockTransaction.findByIdAndUpdate(
  //   stockTransactionId,
  //   { $inc: { quantityLeft: -quantityToDeduct } },
  //   { new: true }
  // );
  stockTransaction.quantityLeft -= quantityToDeduct;
  await stockTransaction.save();

  // return {
  //   stockTransactionId: stockTransaction._id,
  //   deductedQuantity: quantityToDeduct,
  //   remainingQuantity: updatedStock?.quantityLeft || 0,
  // };

  return {
    stockTransactionId: stockTransaction._id,
    deductedQuantity: quantityToDeduct,
    remainingQuantity: stockTransaction.quantityLeft,
  };
}

// =============================================
// Helper: Deduct Stock FIFO (Updated for Product)
// =============================================
async function deductStockFIFO(
  productId: mongoose.Types.ObjectId,
  quantityToDeduct: number
): Promise<Array<{
  stockTransactionId: mongoose.Types.ObjectId;
  deductedQuantity: number;
  remainingQuantity: number;
}>> {
  const availableStock = await StockTransaction.find({
    productId, // Changed from subProductId
    stockType: 'Buy',
    quantityLeft: { $gt: 0 },
  }).sort({ purchaseDate: 1, createdAt: 1 });

  const totalAvailable = availableStock.reduce(
    (sum, stock) => sum + (stock.quantityLeft || 0),
    0
  );

  if (totalAvailable < quantityToDeduct) {
    throw new ApiError(
      `Insufficient stock. Required: ${quantityToDeduct}, Available: ${totalAvailable}`,
      400
    );
  }

  let remainingToDeduct = quantityToDeduct;
  const deductions = [];

  for (const stock of availableStock) {
    if (remainingToDeduct <= 0) break;

    const availableInThisStock = stock.quantityLeft || 0;
    const deductFromThis = Math.min(availableInThisStock, remainingToDeduct);

    // //NOTE - Old (X endAt)
    // const updated = await StockTransaction.findByIdAndUpdate(
    //   stock._id,
    //   { $inc: { quantityLeft: -deductFromThis } },
    //   { new: true }
    // );
    stock.quantityLeft -= deductFromThis;
    await stock.save();

    // deductions.push({
    //   stockTransactionId: stock._id,
    //   deductedQuantity: deductFromThis,
    //   remainingQuantity: updated?.quantityLeft || 0,
    // });

    deductions.push({
      stockTransactionId: stock._id,
      deductedQuantity: deductFromThis,
      remainingQuantity: stock.quantityLeft,
    });

    remainingToDeduct -= deductFromThis;
  }

  return deductions;
}

// =============================================
// POST - Create Purchase Transaction
// =============================================
const createPurchaseHandler = async (data: CreatePurchaseDto) => {
  const studentId = new mongoose.Types.ObjectId(data.studentId);

  const performedBy = data.performedBy
    ? new mongoose.Types.ObjectId(data.performedBy)
    : undefined;

  const student = await Student.findById(studentId);
  if (!student) {
    throw new ApiError('Student not found', 404);
  }

  if (!student.isActive) {
    throw new ApiError('Student account is inactive', 400);
  }

  const processedItems = await Promise.all(
    data.items.map(async (item) => {
      const productId = new mongoose.Types.ObjectId(item.productId);

      // Verify product exists
      const product = await Product.findById(productId);
      if (!product) {
        throw new ApiError(`Product not found: ${item.productId}`, 404);
      }

      if (!product.isActive) {
        throw new ApiError(`Product is inactive: ${product.name}`, 400);
      }

      const totalPrice = item.quantity * item.price;

      let stockDeduction;
      let primaryStockTransactionId;

      if (item.stockTransactionId) {
        const stockTransactionId = new mongoose.Types.ObjectId(item.stockTransactionId);
        stockDeduction = await deductStockByTransactionId(stockTransactionId, item.quantity);
        primaryStockTransactionId = stockTransactionId;
      } else {
        const fifoDeductions = await deductStockFIFO(productId, item.quantity);
        stockDeduction = fifoDeductions;
        primaryStockTransactionId = fifoDeductions[0]?.stockTransactionId;
      }

      return {
        categoryId: item.categoryId
          ? new mongoose.Types.ObjectId(item.categoryId)
          : product.categoryId,
        productId,
        stockTransactionId: primaryStockTransactionId,
        quantity: item.quantity,
        price: item.price,
        totalPrice,
        _deduction: stockDeduction,
      };
    })
  );

  const totalAmount = processedItems.reduce((sum, item) => sum + item.totalPrice, 0);

  if (student.balance < totalAmount && !WILD_ROLL_NUMBERS.includes(student.rollNumber)) {
    throw new ApiError(
      `Insufficient balance. Required: ₹${totalAmount}, Available: ₹${student.balance}`,
      400
    );
  }

  const updatedStudent = await Student.findByIdAndUpdate(
    studentId,
    { $inc: { balance: -totalAmount } },
    { new: true, runValidators: true }
  );

  const transactionItems = processedItems.map((item) => {
    const { _deduction, ...rest } = item;
    return rest;
  });

  const transaction = await Transaction.create({
    studentId,
    id: student.id,
    year: student.year,
    rollNumber: student.rollNumber,
    items: transactionItems,
    totalAmount,
    status: 'Completed',
    type: 'Purchase',
    performedBy,
  });

  return successResponse(
    {
      transaction,
      student: {
        id: updatedStudent?._id,
        name: updatedStudent?.name,
        rollNumber: updatedStudent?.rollNumber,
        previousBalance: student.balance,
        newBalance: updatedStudent?.balance,
        amountDeducted: totalAmount,
      },
      stockDeductions: processedItems.map((item) => ({
        productId: item.productId,
        stockTransactionId: item.stockTransactionId,
        quantity: item.quantity,
        deductionDetails: item._deduction,
      })),
    },
    201,
    'Purchase transaction created successfully'
  );
};

// =============================================
// POST - Create Topup Transaction
// =============================================
const createTopupHandler = async (data: CreateTopupDto) => {
  const studentId = new mongoose.Types.ObjectId(data.studentId);
  const performedBy = data.performedBy
    ? new mongoose.Types.ObjectId(data.performedBy)
    : undefined;

  const student = await Student.findById(studentId);
  if (!student) {
    throw new ApiError('Student not found', 404);
  }

  const previousBalance = student.balance;

  const updatedStudent = await Student.findByIdAndUpdate(
    studentId,
    { $inc: { balance: data.totalAmount } },
    { new: true, runValidators: true }
  );

  const transaction = await Transaction.create({
    studentId,
    id: student.id,
    year: student.year,
    rollNumber: student.rollNumber,
    items: [],
    totalAmount: data.totalAmount,
    status: 'Completed',
    type: 'Topup',
    performedBy,
    reason: data.reason,
  });

  return successResponse(
    {
      transaction,
      student: {
        id: updatedStudent?._id,
        name: updatedStudent?.name,
        rollNumber: updatedStudent?.rollNumber,
        previousBalance,
        newBalance: updatedStudent?.balance,
        amountAdded: data.totalAmount,
      },
    },
    201,
    'Topup transaction created successfully'
  );
};

// =============================================
// POST - Create Deduction Transaction
// =============================================
const createDeductionHandler = async (data: CreateDeductionDto) => {
  const studentId = new mongoose.Types.ObjectId(data.studentId);
  const performedBy = data.performedBy
    ? new mongoose.Types.ObjectId(data.performedBy)
    : undefined;

  const student = await Student.findById(studentId);
  if (!student) {
    throw new ApiError('Student not found', 404);
  }

  if (student.balance < data.totalAmount) {
    throw new ApiError(
      `Insufficient balance. Required: ₹${data.totalAmount}, Available: ₹${student.balance}`,
      400
    );
  }

  const previousBalance = student.balance;

  const updatedStudent = await Student.findByIdAndUpdate(
    studentId,
    { $inc: { balance: -data.totalAmount } },
    { new: true, runValidators: true }
  );

  const transaction = await Transaction.create({
    studentId,
    id: student.id,
    year: student.year,
    rollNumber: student.rollNumber,
    items: [],
    totalAmount: data.totalAmount,
    status: 'Completed',
    type: 'Deduction',
    performedBy,
    reason: data.reason,
  });

  return successResponse(
    {
      transaction,
      student: {
        id: updatedStudent?._id,
        name: updatedStudent?.name,
        rollNumber: updatedStudent?.rollNumber,
        previousBalance,
        newBalance: updatedStudent?.balance,
        amountDeducted: data.totalAmount,
      },
    },
    201,
    'Deduction transaction created successfully'
  );
};

// =============================================
// Main POST Handler
// =============================================
const createTransactionHandler = async (req: Request) => {
  await connectDB();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError('Invalid JSON in request body', 400, 'INVALID_JSON');
  }

  if (!body || typeof body !== 'object') {
    throw new ApiError('Request body must be an object', 400);
  }

  const bodyObj = body as Record<string, unknown>;
  const type = bodyObj.type || (bodyObj.items ? 'Purchase' : undefined);

  if (type === 'Purchase' || bodyObj.items) {
    const data = validateParsedBody(body, createPurchaseTransactionSchema);
    return createPurchaseHandler(data);
  } else if (type === 'Topup') {
    const data = validateParsedBody(body, createTopupTransactionSchema);
    return createTopupHandler(data);
  } else if (type === 'Deduction') {
    const data = validateParsedBody(body, createDeductionTransactionSchema);
    return createDeductionHandler(data);
  }

  throw new ApiError(
    'Invalid transaction type. Must be Purchase, Topup, or Deduction',
    400,
    'INVALID_TRANSACTION_TYPE'
  );
};

// =============================================
// Export Route
// =============================================
export const POST = withErrorHandler(createTransactionHandler);
