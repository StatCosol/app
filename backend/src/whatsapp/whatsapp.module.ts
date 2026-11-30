import { Global, Module } from '@nestjs/common';
import { WhatsAppService } from './whatsapp.service';
import { WhatsAppNotifierService } from './whatsapp-notifier.service';
import { WhatsAppAdminService } from './whatsapp-admin.service';
import {
  WhatsAppAdminController,
  WhatsAppPreferenceController,
  WhatsAppWebhookController,
} from './whatsapp.controller';

/** Global so alert producers can inject the notifier without import churn. */
@Global()
@Module({
  controllers: [
    WhatsAppAdminController,
    WhatsAppPreferenceController,
    WhatsAppWebhookController,
  ],
  providers: [WhatsAppService, WhatsAppNotifierService, WhatsAppAdminService],
  exports: [WhatsAppService, WhatsAppNotifierService],
})
export class WhatsAppModule {}
