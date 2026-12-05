import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { VerificationModule } from '../verification/verification.module';
import { ChatModule } from '../chat/chat.module';
import { ProductModule } from '../product/product.module';

import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

import { AdminMetricsController } from './admin-metrics.controller';
import { AdminMetricsService } from './admin-metrics.service';

import { AdminFinanceController } from './admin-finance.controller';
import { AdminFinanceService } from './admin-finance.service';

import { AdminControlCenterController } from './admin-control-center.controller';
import { AdminControlCenterService } from './admin-control-center.service';
import { AdminIyzicoWebhookController } from './admin-iyzico-webhook.controller';
import { AdminIyzicoWebhookService } from './admin-iyzico-webhook.service';

@Module({
  imports: [PrismaModule, ChatModule, ProductModule, VerificationModule],
  controllers: [
    AdminController,
    AdminMetricsController,
    AdminFinanceController,
    AdminControlCenterController,
    AdminIyzicoWebhookController,
  ],
  providers: [
    AdminService,
    AdminMetricsService,
    AdminFinanceService,
    AdminControlCenterService,
    AdminIyzicoWebhookService,
  ],
})
export class AdminModule {}
