-- Scheduled payments/subscription jobs, additive only.
--
-- Two reminder notification types so "7 days" and "1 day" are distinguishable
-- in the in-app list. The pre-existing SUBSCRIPTION_EXPIRING value is kept for
-- rows written before this migration.
ALTER TYPE "NotificationType" ADD VALUE 'SUBSCRIPTION_EXPIRING_7D';
ALTER TYPE "NotificationType" ADD VALUE 'SUBSCRIPTION_EXPIRING_1D';

CREATE TYPE "SubscriptionReminderKind" AS ENUM ('EXPIRING_7D', 'EXPIRING_1D');

-- One row per reminder actually sent. The unique key is the dedupe mechanism
-- for repeated runs and for two API instances racing on the same job.
CREATE TABLE "SubscriptionReminderLog" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "kind" "SubscriptionReminderKind" NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionReminderLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SubscriptionReminderLog_subscriptionId_kind_endDate_key"
    ON "SubscriptionReminderLog"("subscriptionId", "kind", "endDate");

CREATE INDEX "SubscriptionReminderLog_createdAt_idx"
    ON "SubscriptionReminderLog"("createdAt");

ALTER TABLE "SubscriptionReminderLog"
    ADD CONSTRAINT "SubscriptionReminderLog_subscriptionId_fkey"
    FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
