-- The initial migration created "Part" and "ServiceReminder" with column names
-- that no longer match schema.prisma. Rename them in place (no data loss).

-- Part
ALTER TABLE "Part" RENAME COLUMN "name" TO "partName";
ALTER TABLE "Part" RENAME COLUMN "sku" TO "partCode";
ALTER TABLE "Part" RENAME COLUMN "description" TO "partDescription";
ALTER TABLE "Part" RENAME COLUMN "unitPrice" TO "partPrice";
ALTER TABLE "Part" RENAME COLUMN "stockQuantity" TO "availableStock";
ALTER TABLE "Part" RENAME COLUMN "reorderLevel" TO "minimumStock";
ALTER TABLE "Part" RENAME COLUMN "isActive" TO "isAvailable";
ALTER TABLE "Part" RENAME COLUMN "createdAt" TO "createdDate";
ALTER TABLE "Part" RENAME COLUMN "updatedAt" TO "updatedDate";

ALTER INDEX "Part_sku_key" RENAME TO "Part_partCode_key";
ALTER INDEX "Part_name_idx" RENAME TO "Part_partName_idx";
ALTER INDEX "Part_stockQuantity_idx" RENAME TO "Part_availableStock_idx";

-- ServiceReminder
ALTER TABLE "ServiceReminder" RENAME COLUMN "message" TO "reminderMessage";
ALTER TABLE "ServiceReminder" RENAME COLUMN "dueDate" TO "reminderDate";
ALTER TABLE "ServiceReminder" RENAME COLUMN "dueMileage" TO "reminderMileage";
ALTER TABLE "ServiceReminder" RENAME COLUMN "status" TO "reminderStatus";
ALTER TABLE "ServiceReminder" RENAME COLUMN "sentAt" TO "notificationSentAt";
ALTER TABLE "ServiceReminder" RENAME COLUMN "serviceOrderId" TO "relatedServiceOrderId";

ALTER INDEX "ServiceReminder_status_dueDate_idx" RENAME TO "ServiceReminder_reminderStatus_reminderDate_idx";
ALTER TABLE "ServiceReminder" RENAME CONSTRAINT "ServiceReminder_serviceOrderId_fkey" TO "ServiceReminder_relatedServiceOrderId_fkey";
