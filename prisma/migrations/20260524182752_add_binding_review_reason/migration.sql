-- CreateEnum
CREATE TYPE "BindingReviewReason" AS ENUM ('LOW_MATTING_CONFIDENCE');

-- AlterTable
ALTER TABLE "Binding" ADD COLUMN     "reviewReason" "BindingReviewReason";
