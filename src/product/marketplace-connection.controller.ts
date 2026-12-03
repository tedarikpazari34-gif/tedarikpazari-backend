import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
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
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CompanyStatusGuard } from '../common/company-status/company-status.guard';
import { MarketplaceConnectionService } from './marketplace-connection.service';

class CreateTrendyolConnectionDto {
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

class TrendyolProductPreviewDto {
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

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TrendyolPreviewVariantDto)
  variants!: TrendyolPreviewVariantDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TrendyolPreviewAttributeDto)
  attributes?: TrendyolPreviewAttributeDto[];
}

@Controller('seller/marketplace-connections')
@UseGuards(JwtAuthGuard, CompanyStatusGuard)
export class MarketplaceConnectionController {
  constructor(private readonly connections: MarketplaceConnectionService) {}

  @Post('trendyol')
  createTrendyolConnection(
    @Req() request: { user: { role: Role; companyId: string } },
    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }))
    input: CreateTrendyolConnectionDto,
  ) {
    return this.connections.createTrendyolConnection(request.user, input);
  }

  @Get('trendyol')
  @Header('Cache-Control', 'private, no-store')
  listTrendyolConnections(@Req() request: { user: { role: Role; companyId: string } }) {
    return this.connections.listTrendyolConnections(request.user);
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
