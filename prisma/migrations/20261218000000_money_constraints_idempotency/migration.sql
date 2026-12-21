BEGIN;

-- Reject amounts that would lose precision.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM transactions WHERE amount::numeric <> round(amount::numeric, 2)) THEN
    RAISE EXCEPTION 'Expected amounts in whole cents';
  END IF;
END $$;

-- DropForeignKey
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_account_from_fkey";

-- DropForeignKey
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_account_to_fkey";

-- DropForeignKey
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_parent_id_fkey";

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "idempotency_key" VARCHAR(128),
ALTER COLUMN "amount" SET DATA TYPE DECIMAL(18,2),
ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE UNIQUE INDEX "users_name_key" ON "users"("name");

-- CreateIndex
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_idempotency_key_key" ON "transactions"("idempotency_key");

-- CreateIndex
CREATE INDEX "transactions_account_from_created_at_idx" ON "transactions"("account_from", "created_at");

-- CreateIndex
CREATE INDEX "transactions_account_to_created_at_idx" ON "transactions"("account_to", "created_at");

-- CreateIndex
CREATE INDEX "transactions_parent_id_idx" ON "transactions"("parent_id");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_from_fkey" FOREIGN KEY ("account_from") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_to_fkey" FOREIGN KEY ("account_to") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "transactions_has_side_check" CHECK ("account_from" IS NOT NULL OR "account_to" IS NOT NULL),
  ADD CONSTRAINT "transactions_distinct_sides_check" CHECK ("account_from" IS DISTINCT FROM "account_to");

ALTER TABLE "accounts"
  ADD CONSTRAINT "accounts_currency_format_check" CHECK ("currency" ~ '^[A-Z]{3}$');

-- Seed rows use explicit IDs.
SELECT setval(pg_get_serial_sequence('users', 'id'), max(id)) FROM users;
SELECT setval(pg_get_serial_sequence('accounts', 'id'), max(id)) FROM accounts;
SELECT setval(pg_get_serial_sequence('transactions', 'id'), max(id)) FROM transactions;

COMMIT;
