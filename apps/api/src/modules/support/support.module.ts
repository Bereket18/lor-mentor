import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { SupportController } from './support.controller';
import { AdminSupportController } from './admin-support.controller';
import { SupportPublicController } from './support-public.controller';
import { SupportService } from './support.service';
import { SupportAttachmentsService } from './support-attachments.service';
import { SUPPORT_MAIL_QUEUE } from './support-mail.constants';
import { SupportMailCryptoService } from './support-mail.crypto';
import { SupportMailProcessor } from './support-mail.processor';
import { SupportMailService } from './support-mail.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { MailModule } from '../mail/mail.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    NotificationsModule,
    MailModule,
    AuditModule,
    // Support notification mail runs on the same BullMQ/Redis pattern as
    // sign-in mail: a mail outage must be retried, not swallowed.
    BullModule.registerQueue({
      name: SUPPORT_MAIL_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        // Failed jobs contain only ciphertext, and the audit trail of the
        // ticket itself is the durable record.
        removeOnFail: true,
      },
    }),
  ],
  controllers: [
    SupportController,
    AdminSupportController,
    SupportPublicController,
  ],
  providers: [
    SupportService,
    SupportAttachmentsService,
    SupportMailCryptoService,
    SupportMailService,
    SupportMailProcessor,
  ],
  exports: [SupportService, SupportAttachmentsService],
})
export class SupportModule {}
