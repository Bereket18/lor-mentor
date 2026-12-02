-- Bind an OAuth transaction to a signed-in user for the link-Google flow.
--
-- Nullable: every existing row (and every normal sign-in start) keeps NULL and
-- behaves exactly as before. Only a link start sets it, and the callback uses it
-- to decide whether to link an identity or sign someone in.

ALTER TABLE "AuthOAuthTransaction" ADD COLUMN "userId" TEXT;

CREATE INDEX "AuthOAuthTransaction_userId_idx" ON "AuthOAuthTransaction"("userId");

ALTER TABLE "AuthOAuthTransaction"
  ADD CONSTRAINT "AuthOAuthTransaction_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;