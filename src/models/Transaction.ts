// models/Transaction.ts
import mongoose, { Schema, type Document, type Model } from 'mongoose';
import { ObjectId } from 'mongoose';

// ============================================================================
// INTERFACES
// ============================================================================

export interface ITransactionItem {
  categoryId?: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId; // Required - Product is now the base item
  stockTransactionId?: mongoose.Types.ObjectId;
  quantity: number;
  price: number;
  totalPrice: number;
}

export interface ITransaction extends Document {
  studentId: mongoose.Types.ObjectId;
  id: number;
  year: string;
  rollNumber: number;
  items?: ITransactionItem[];
  totalAmount: number;
  status: "Pending" | "Completed" | "Cancelled";
  type: "Purchase" | "Topup" | "Deduction" | "Partial Reverted" | "Partial Revert" | "Reverted" | "Revert";
  reason?: string;
  performedBy: ObjectId;
  /** On 'Revert' / 'Partial Revert' records: the sale (Purchase) they return. */
  originalTransactionId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ============================================================================
// SUB-SCHEMA
// ============================================================================

const TransactionItemSchema = new Schema<ITransactionItem>(
  {
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: "Category",
    },
    productId: {
      type: Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Product ID is required"],
    },
    stockTransactionId: {
      type: Schema.Types.ObjectId,
      ref: "StockTransaction",
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, "Quantity must be at least 1"],
    },
    price: {
      type: Number,
      required: true,
      min: [0, "Price cannot be negative"],
    },
    totalPrice: {
      type: Number,
      required: true,
      min: [0, "Total price cannot be negative"],
    },
  },
  { _id: false }
);

// ============================================================================
// MAIN SCHEMA
// ============================================================================

const TransactionSchema = new Schema<ITransaction>(
  {
    studentId: {
      type: Schema.Types.ObjectId,
      ref: "Student",
      required: true,
      index: true,
    },
    id: {
      type: Number,
      required: true,
      index: true,
    },
    year: {
      type: String,
      required: true,               // ← snapshot from ConsumerYearConfig.consumerYear at txn time
      index: true,
    },
    rollNumber: {
      type: Number,
      required: true,               // ← snapshot of student's rollNo at txn time
    },
    items: {
      type: [TransactionItemSchema],
      required: false,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: [0, "Total amount cannot be negative"],
    },
    status: {
      type: String,
      enum: {
        values: ["Pending", "Completed", "Cancelled"],
        message: "{VALUE} is not a valid status",
      },
      default: "Completed",
      index: true,
    },
    type: {
      type: String,
      enum: {
        values: ["Purchase", "Topup", "Deduction", "Partial Reverted", "Partial Revert", "Reverted", "Revert"],
        message: "{VALUE} is not a valid transaction type",
      },
      default: "Purchase",
      index: true,
    },
    reason: {
      type: String,
      trim: true,
    },
    performedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
    // Return records → the sale they return (sales minus returns in reports, remaining qty per line)
    originalTransactionId: {
      type: Schema.Types.ObjectId,
      ref: "Transaction",
      required: false,
    },
  },
  {
    timestamps: true,
    collection: "transactions",
  }
);

// ============================================================================
// INDEXES
// ============================================================================

TransactionSchema.index({ rollNumber: 1, year: 1 })   // seller search by roll + year
TransactionSchema.index({ studentId: 1, createdAt: -1 });
TransactionSchema.index({ performedBy: 1, createdAt: -1 });
TransactionSchema.index({ status: 1, type: 1 });
TransactionSchema.index({ createdAt: -1 });
TransactionSchema.index({ "items.productId": 1 });
// Only return records have the field → partial index keeps it small
TransactionSchema.index(
  { originalTransactionId: 1 },
  { partialFilterExpression: { originalTransactionId: { $exists: true } } }
);

// ============================================================================
// MIDDLEWARE - Data Validation
// ============================================================================

// Validate totalAmount matches sum of items for Purchase transactions
TransactionSchema.pre("save", function (next) {
  if (this.type === "Purchase" && this.items && this.items.length > 0) {
    // First validate each item's totalPrice
    for (const item of this.items) {
      const expectedTotal = item.quantity * item.price;
      if (Math.abs(item.totalPrice - expectedTotal) > 0.01) {
        return next(
          new Error(
            `Item totalPrice mismatch: expected ${expectedTotal}, got ${item.totalPrice}`
          )
        );
      }
    }

    // Then validate the total amount
    const calculatedTotal = this.items.reduce((sum, item) => sum + item.totalPrice, 0);

    if (Math.abs(this.totalAmount - calculatedTotal) > 0.01) {
      return next(
        new Error(
          `Total amount mismatch: expected ${calculatedTotal}, got ${this.totalAmount}`
        )
      );
    }
  }
  next();
});

// Validate items are required for Purchase transactions
TransactionSchema.pre("save", function (next) {
  if (this.type === "Purchase") {
    if (!this.items || this.items.length === 0) {
      return next(new Error("Items are required for Purchase transactions"));
    }
  }
  next();
});

// Validate reason is required for Deduction transactions
TransactionSchema.pre("save", function (next) {
  if (this.type === "Deduction") {
    if (!this.reason || this.reason.trim().length === 0) {
      return next(new Error("Reason is required for Deduction transactions"));
    }
  }
  next();
});

// ============================================================================
// STATIC METHODS
// ============================================================================

TransactionSchema.statics.getStudentBalance = async function (
  studentId: mongoose.Types.ObjectId
): Promise<number> {
  const result = await this.aggregate([
    {
      $match: {
        studentId: new mongoose.Types.ObjectId(studentId),
        status: "Completed",
      },
    },
    {
      $group: {
        _id: "$type",
        total: { $sum: "$totalAmount" },
      },
    },
  ]);

  let balance = 0;
  result.forEach((item) => {
    if (item._id === "Topup") balance += item.total;
    if (item._id === "Purchase" || item._id === "Deduction") balance -= item.total;
  });

  return Math.max(0, balance);
};

TransactionSchema.statics.getStudentTransactionHistory = async function (
  studentId: mongoose.Types.ObjectId,
  limit: number = 50
) {
  return await this.find({ studentId, status: "Completed" })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate("items.productId", "name size imageURL")
    .populate("items.categoryId", "name")
    .lean();
};

// ============================================================================
// MODEL EXPORT
// ============================================================================

interface ITransactionModel extends Model<ITransaction> {
  getStudentBalance(studentId: mongoose.Types.ObjectId): Promise<number>;
  getStudentTransactionHistory(
    studentId: mongoose.Types.ObjectId,
    limit?: number
  ): Promise<ITransaction[]>;
}

export const Transaction: ITransactionModel =
  (mongoose.models.Transaction as ITransactionModel) ||
  mongoose.model<ITransaction, ITransactionModel>("Transaction", TransactionSchema);