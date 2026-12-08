import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CompanyStatusGuard } from '../common/company-status/company-status.guard';
import { MarketplaceConnectionService } from './marketplace-connection.service';

class CreateMarketplaceConnectionDto {
  @IsString()
  @Matches(/^[1-9][0-9]{0,19}$/)
  externalStoreId!: string;

  @IsString()
  @Length(1, 512)
  apiKey!: string;

  @IsString()
  @Length(1, 512)
  apiSecret!: string;
}

class TrendyolPreviewVariantDto {
  @IsString()
  @Length(1, 100)
  barcode!: string;

  @IsString()
  @Length(1, 100)
  sku!: string;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  price!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  stockQuantity!: number;
}

class TrendyolPreviewAttributeDto {
  @IsString()
  @Length(1, 100)
  attributeCode!: string;

  @IsString()
  @Length(1, 1000)
  value!: string;
}

class MarketplaceProductPreviewDto {
  @IsString()
  @Length(1, 100)
  sku!: string;

  @IsString()
  @Length(1, 512)
  categoryPath!: string;

  @IsString()
  @Length(1, 30)
  unitType!: string;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  moq!: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  basePrice!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  stockQuantity!: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TrendyolPreviewAttributeDto)
  attributes?: TrendyolPreviewAttributeDto[];
}

class TrendyolProductPreviewDto extends MarketplaceProductPreviewDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TrendyolPreviewVariantDto)
  variants!: TrendyolPreviewVariantDto[];
}

class UpdateMarketplaceStockDto {
  @ValidateIf((_object, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  expectedStock!: number | null;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  expectedReservedQuantity!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  newTotalStock!: number;
}

class UpdateTrendyolStockDto extends UpdateMarketplaceStockDto {
  @IsString()
  @Length(1, 100)
  expectedBarcode!: string;
}

class MarketplaceStockCheckSettingsDto {
  @IsBoolean()
  isActive!: boolean;

  @IsInt()
  @Min(30)
  @Max(1440)
  intervalMinutes!: number;
}

@Controller('seller/marketplace-connections')
@UseGuards(JwtAuthGuard, CompanyStatusGuard)
export class MarketplaceConnectionController {
  constructor(private readonly connections: MarketplaceConnectionService) {}

  @Post(':connectionId/stock-check-preview')
  @Header('Cache-Control', 'private, no-store')
  createStockDifferencePreview(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
    @Body() input: { checkedAt?: unknown; rowIndexes?: unknown },
  ) {
    return this.connections.createStockDifferencePreview(request.user, connectionId, input);
  }

  @Get(':connectionId/stock-check-settings')
  @Header('Cache-Control', 'private, no-store')
  getStockCheckSettings(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
  ) {
    return this.connections.getStockCheckSettings(request.user, connectionId);
  }

  @Put(':connectionId/stock-check-settings')
  @Header('Cache-Control', 'private, no-store')
  setStockCheckSettings(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: MarketplaceStockCheckSettingsDto,
  ) {
    return this.connections.setStockCheckSettings(request.user, connectionId, input);
  }

  @Post('trendyol')
  createTrendyolConnection(
    @Req() request: { user: { role: Role; companyId: string } },
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: CreateMarketplaceConnectionDto,
  ) {
    return this.connections.createTrendyolConnection(request.user, input);
  }

  @Get('trendyol')
  @Header('Cache-Control', 'private, no-store')
  listTrendyolConnections(@Req() request: { user: { role: Role; companyId: string } }) {
    return this.connections.listTrendyolConnections(request.user);
  }

  @Post('n11')
  createN11Connection(
    @Req() request: { user: { role: Role; companyId: string } },
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: CreateMarketplaceConnectionDto,
  ) {
    return this.connections.createN11Connection(request.user, input);
  }

  @Get('n11')
  @Header('Cache-Control', 'private, no-store')
  listN11Connections(@Req() request: { user: { role: Role; companyId: string } }) {
    return this.connections.listN11Connections(request.user);
  }

  @Get('n11/:connectionId/products')
  @Header('Cache-Control', 'private, no-store')
  listN11Products(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
    @Query('page') page?: string,
  ) {
    return this.connections.listN11Products(
      request.user,
      connectionId,
      page === undefined ? 0 : /^[0-9]+$/.test(page) ? Number(page) : NaN,
    );
  }

  @Post('n11/:connectionId/products/:externalProductId/preview')
  previewN11Product(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
    @Param('externalProductId') externalProductId: string,
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: MarketplaceProductPreviewDto,
  ) {
    return this.connections.previewN11Product(
      request.user, connectionId, externalProductId, input,
    );
  }

  @Get('n11/stock-preview/:productId')
  @Header('Cache-Control', 'private, no-store')
  previewN11Stock(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('productId') productId: string,
  ) {
    return this.connections.previewN11Stock(request.user, productId);
  }

  @Patch('n11/stock/:productId')
  @Header('Cache-Control', 'private, no-store')
  updateN11Stock(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('productId') productId: string,
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: UpdateMarketplaceStockDto,
  ) {
    return this.connections.updateN11Stock(request.user, productId, input);
  }

  @Post('n11/:connectionId/verify')
  @Header('Cache-Control', 'private, no-store')
  verifyN11Connection(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
  ) {
    return this.connections.verifyN11Connection(request.user, connectionId);
  }

  @Get('trendyol/stock-preview/:productId')
  @Header('Cache-Control', 'private, no-store')
  previewTrendyolStock(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('productId') productId: string,
  ) {
    return this.connections.previewTrendyolStock(request.user, productId);
  }

  @Patch('trendyol/stock/:productId/variants/:variantId')
  @Header('Cache-Control', 'private, no-store')
  updateTrendyolStock(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: UpdateTrendyolStockDto,
  ) {
    return this.connections.updateTrendyolStock(request.user, productId, variantId, input);
  }

  @Get('trendyol/:connectionId/products')
  @Header('Cache-Control', 'private, no-store')
  listTrendyolProducts(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
    @Query('page') page?: string,
  ) {
    return this.connections.listTrendyolProducts(
      request.user,
      connectionId,
      page === undefined ? 0 : /^[0-9]+$/.test(page) ? Number(page) : NaN,
    );
  }

  @Post('trendyol/:connectionId/products/:contentId/preview')
  previewTrendyolProduct(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
    @Param('contentId') contentId: string,
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: TrendyolProductPreviewDto,
  ) {
    return this.connections.previewTrendyolProduct(
      request.user,
      connectionId,
      contentId,
      input,
    );
  }

  @Post('trendyol/:connectionId/verify')
  verifyTrendyolConnection(
    @Req() request: { user: { role: Role; companyId: string } },
    @Param('connectionId') connectionId: string,
  ) {
    return this.connections.verifyTrendyolConnection(request.user, connectionId);
  }
}
