import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { PrismaModule } from '../prisma/prisma.module';
import { ProductController } from './product.controller';
import { MarketplaceConnectionController } from './marketplace-connection.controller';
import { ProductService } from './product.service';
import { CommonModule } from '../common/common.module';
import { MarketplaceConnectionService } from './marketplace-connection.service';
import { ProductImportService } from './product-import.service';
import { ProductXmlFeedService } from './product-xml-feed.service';
import { ProductCatalogService } from './product-catalog.service';
import { ProductRevisionService } from './product-revision.service';
import { AiModule } from '../ai/ai.module';

@Module({
  imports: [AiModule, CommonModule, PrismaModule],
  controllers: [ProductController, MarketplaceConnectionController],
  exports: [ProductRevisionService],
  providers: [MarketplaceConnectionService, ProductService, ProductImportService, ProductXmlFeedService, ProductCatalogService, ProductRevisionService, PrismaService],
})
export class ProductModule {}
