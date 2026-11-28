-- When the college first answered a ticket. Set once on the first staff reply
-- and never moved, so it survives a status change back to OPEN. Additive and
-- nullable: existing tickets keep NULL until a staff member replies.
ALTER TABLE "SupportTicket"
ADD COLUMN "firstStaffReplyAt" TIMESTAMP(3);
