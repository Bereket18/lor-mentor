import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { ChapaService } from './chapa.service';
import { ChekiService } from './cheki.service';
import { ReceiptService } from './receipt.service';
import { ReceiptVerifierService } from './receipt-verifier.service';
import { PaymentStateMachine } from './payment-state-machine';
import { PaymentsScheduledService } from './payments-scheduled.service';
import { SubscriptionMailService } from './subscription-mail.service';
import { SubscriptionMailProcessor } from './subscription-mail.processor';
import { SUBSCRIPTION_MAIL_QUEUE } from './subscription-mail.constants';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [
    MailModule,
    // Subscription notices are delivered outside the scheduled job, with the
    // same bounded retry policy as the other mail queues.
    BullModule.registerQueue({
      name: SUBSCRIPTION_MAIL_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    }),
  ],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    ChapaService,
    ChekiService,
    ReceiptService,
    ReceiptVerifierService,
    PaymentStateMachine,
    PaymentsScheduledService,
    SubscriptionMailService,
    SubscriptionMailProcessor,
  ],
  exports: [PaymentsService, PaymentStateMachine],
})
export class PaymentsModule {}
