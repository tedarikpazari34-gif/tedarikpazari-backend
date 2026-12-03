import {
  BadRequestException,
  ConflictException,
  BadGatewayException,
  NotFoundException,
  ServiceUnavailableException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { MarketplaceProvider, Prisma, Role } from '@prisma/client';
import { SensitiveDataService } from '../common/security/sensitive-data.service';
import { PrismaService } from '../prisma.service';
import { ProductImportService } from './product-import.service';

@Injectable()
export class MarketplaceConnectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sensitiveData: SensitiveDataService,
    private readonly productImport: ProductImportService,
  ) {}

  async createTrendyolConnection(
    user: { role: Role; companyId: string },
    input: { externalStoreId: string; apiKey: string; apiSecret: string },
  ) {
    await this.productImport.assertImportAccess(user);

    const externalStoreId = input.externalStoreId.trim();
    const apiKey = input.apiKey.trim();
    const apiSecret = input.apiSecret.trim();

    if (!/^[1-9][0-9]{0,19}$/.test(externalStoreId)) {
      throw new BadRequestException('Geçerli bir Trendyol satıcı numarası girin');
    }

    if (!apiKey || !apiSecret || apiKey.length > 512 || apiSecret.length > 512) {
      throw new BadRequestException('Trendyol API anahtarı ve gizli anahtarı geçersiz');
    }

    const encryptedCredentials = this.sensitiveData.encrypt(
      JSON.stringify({ apiKey, apiSecret }),
    );

    if (!encryptedCredentials || !this.sensitiveData.isEncrypted(encryptedCredentials)) {
      throw new InternalServerErrorException('Mağaza kimlik bilgileri şifrelenemedi');
    }

    try {
      return await this.prisma.marketplaceConnection.create({
        data: {
          sellerId: user.companyId,
          provider: MarketplaceProvider.TRENDYOL,
          externalStoreId,
          encryptedCredentials,
          isEnabled: false,
        },
        select: {
          id: true,
          provider: true,
          externalStoreId: true,
          isEnabled: true,
          createdAt: true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Bu Trendyol mağazası zaten kayıtlı');
      }

      throw new InternalServerErrorException('Trendyol mağazası kaydedilemedi');
    }
  }

  async listTrendyolConnections(user: { role: Role; companyId: string }) {
    await this.productImport.assertImportAccess(user);

    return this.prisma.marketplaceConnection.findMany({
      where: {
        sellerId: user.companyId,
        provider: MarketplaceProvider.TRENDYOL,
      },
      select: {
        id: true,
        provider: true,
        externalStoreId: true,
        isEnabled: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async verifyTrendyolConnection(
    user: { role: Role; companyId: string },
    connectionId: string,
  ) {
    await this.fetchTrendyolProducts(user, connectionId, 0, 1);
    return { verified: true };
  }

  async listTrendyolProducts(
    user: { role: Role; companyId: string },
    connectionId: string,
    page: number,
  ) {
    if (!Number.isSafeInteger(page) || page < 0 || page > 499) {
      throw new BadRequestException('Geçersiz ürün sayfası');
    }

    const size = 20;
    const body = await this.fetchTrendyolProducts(user, connectionId, page, size);
    const items = body.content.map((entry: unknown) => {
      const product = this.asRecord(entry);
      if (!product || !Number.isSafeInteger(product.contentId) || typeof product.title !== 'string') {
        throw new BadGatewayException('Trendyol geçersiz ürün bilgisi verdi');
      }

      const variants = Array.isArray(product.variants) ? product.variants : [];
      return {
        contentId: String(product.contentId),
        title: product.title,
        productMainId: typeof product.productMainId === 'string' ? product.productMainId : null,
        variants: variants.map((entry: unknown) => {
          const variant = this.asRecord(entry);
          if (!variant || typeof variant.barcode !== 'string' || !variant.barcode.trim()) {
            throw new BadGatewayException('Trendyol geçersiz varyant bilgisi verdi');
          }

          const stock = this.asRecord(variant.stock)?.quantity;
          const price = this.asRecord(variant.price)?.salePrice;
          return {
            barcode: variant.barcode,
            stockCode: typeof variant.stockCode === 'string' ? variant.stockCode : null,
            sourceStock: typeof stock === 'number' && Number.isSafeInteger(stock) && stock >= 0
              ? stock : null,
            sourceSalePrice: typeof price === 'number' && Number.isFinite(price) && price >= 0
              ? price : null,
          };
        }),
      };
    });

    const { totalPages } = body;
    return {
      page,
      items,
      hasMore: page < 499 && (
        typeof totalPages === 'number' && Number.isSafeInteger(totalPages)
          ? page + 1 < totalPages
          : items.length === size
      ),
    };
  }

  async previewTrendyolProduct(
    user: { role: Role; companyId: string },
    connectionId: string,
    contentId: string,
    input: {
      sku: string;
      categoryPath: string;
      unitType: string;
      moq: number;
      basePrice: number;
      stockQuantity: number;
      attributes?: Array<{ attributeCode: string; value: string }>;
      variants: Array<{
        barcode: string;
        sku: string;
        price: number;
        stockQuantity: number;
      }>;
    },
  ) {
    if (!/^[1-9][0-9]{0,15}$/.test(contentId) || !Number.isSafeInteger(Number(contentId))) {
      throw new BadRequestException('Geçersiz Trendyol ürün numarası');
    }

    const barcodes = new Set(input.variants.map((item) => item.barcode.trim()));
    const variantSkus = new Set(input.variants.map((item) => item.sku.trim().toUpperCase()));
    if (
      input.variants.length < 1 ||
      input.variants.length > 100 ||
      barcodes.size !== input.variants.length ||
      variantSkus.size !== input.variants.length ||
      barcodes.has('') ||
      variantSkus.has('') ||
      input.variants.some((item) =>
        !Number.isFinite(item.price) || item.price < 0 ||
        !Number.isSafeInteger(item.stockQuantity) || item.stockQuantity < 0,
      )
    ) {
      throw new BadRequestException('Seçili varyantların SKU, barkod, fiyat ve stok bilgilerini kontrol edin');
    }

    const body = await this.fetchTrendyolProducts(user, connectionId, 0, 1, contentId);
    const product = body.content
      .map((entry) => this.asRecord(entry))
      .find((entry) => entry?.contentId === Number(contentId));

    if (!product || typeof product.title !== 'string' || !product.title.trim()) {
      throw new NotFoundException('Seçilen ürün Trendyol mağazasında bulunamadı');
    }

    const sourceVariants = Array.isArray(product.variants) ? product.variants : [];
    const variantsByBarcode = new Map(
      sourceVariants.flatMap((entry: unknown) => {
        const variant = this.asRecord(entry);
        return variant && typeof variant.barcode === 'string'
          ? [[variant.barcode, variant] as const]
          : [];
      }),
    );
    const brand = this.asRecord(product.brand)?.name;
    const sku = input.sku.trim().toUpperCase();
    const variants = input.variants.map((item, index) => {
      const barcode = item.barcode.trim();
      const variant = variantsByBarcode.get(barcode);
      if (!variant) {
        throw new BadRequestException('Seçilen varyant bu Trendyol ürününe ait değil');
      }

      const attributes = Array.isArray(variant.attributes) ? variant.attributes : [];
      const name = attributes
        .map((entry: unknown) => this.asRecord(entry)?.attributeValue)
        .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
        .join(' / ');

      return {
        rowNumber: index + 1,
        raw: {
          parentSku: sku,
          name: name || barcode,
          sku: item.sku.trim().toUpperCase(),
          barcode,
          manufacturerCode: null,
          price: item.price,
          stockQuantity: item.stockQuantity,
          isActive: true,
          sortOrder: index,
        },
      };
    });

    const attributes = input.attributes?.map((attribute, index) => ({
      rowNumber: index + 1,
      raw: {
        parentSku: sku,
        attributeCode: attribute.attributeCode.trim(),
        value: attribute.value.trim(),
      },
    }));

    return this.productImport.createMarketplacePreview(user, {
      sourceLabel: `Trendyol · Ürün ${contentId}`,
      marketplaceOrigin: {
        provider: MarketplaceProvider.TRENDYOL,
        connectionId,
        externalProductId: contentId,
      },
      title: product.title,
      description: typeof product.description === 'string' ? product.description : undefined,
      brand: typeof brand === 'string' ? brand : undefined,
      sku,
      categoryPath: input.categoryPath,
      unitType: input.unitType,
      moq: input.moq,
      basePrice: input.basePrice,
      stockQuantity: input.stockQuantity,
      relatedRows: { variants, ...(attributes?.length ? { attributes } : {}) },
    });
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  }

  private async fetchTrendyolProducts(
    user: { role: Role; companyId: string },
    connectionId: string,
    page: number,
    size: number,
    contentId?: string,
  ) {
    await this.productImport.assertImportAccess(user);

    const connection = await this.prisma.marketplaceConnection.findFirst({
      where: {
        id: connectionId,
        sellerId: user.companyId,
        provider: MarketplaceProvider.TRENDYOL,
      },
      select: { externalStoreId: true, encryptedCredentials: true },
    });

    if (!connection) {
      throw new NotFoundException('Trendyol mağaza kaydı bulunamadı');
    }

    const credentials = this.readTrendyolCredentials(connection.encryptedCredentials);
    const url = new URL(
      `/integration/product/sellers/${encodeURIComponent(connection.externalStoreId)}/products/approved`,
      'https://apigw.trendyol.com',
    );
    url.searchParams.set('page', String(page));
    url.searchParams.set('size', String(size));
    if (contentId) url.searchParams.set('contentId', contentId);

    const authorization = Buffer.from(
      `${credentials.apiKey}:${credentials.apiSecret}`,
      'utf8',
    ).toString('base64');

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: `Basic ${authorization}`,
          'User-Agent': `${connection.externalStoreId} - NexTedarikPazari`,
          Accept: 'application/json',
        },
      });
    } catch {
      throw new BadGatewayException('Trendyol bağlantısı kurulamadı');
    }

    if (response.status === 401 || response.status === 403) {
      throw new BadRequestException('Trendyol erişimi reddetti. Mağaza ve API bilgilerini kontrol edin');
    }
    if (response.status === 429) {
      throw new ServiceUnavailableException('Trendyol istek sınırına ulaşıldı. Bir süre sonra tekrar deneyin');
    }
    if (!response.ok) {
      throw new BadGatewayException('Trendyol bağlantısı doğrulanamadı');
    }

    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== 'object' || !('content' in body) || !Array.isArray(body.content)) {
      throw new BadGatewayException('Trendyol geçersiz bir ürün listesi yanıtı verdi');
    }

    const content: unknown[] = body.content;
    return {
      content,
      totalPages: 'totalPages' in body ? body.totalPages : undefined,
    };
  }

  private readTrendyolCredentials(encryptedCredentials: string) {
    if (!this.sensitiveData.isEncrypted(encryptedCredentials)) {
      throw new InternalServerErrorException('Mağaza kimlik bilgileri okunamadı');
    }

    const plaintext = this.sensitiveData.decrypt(encryptedCredentials);
    let parsed: unknown;

    try {
      parsed = JSON.parse(plaintext ?? '');
    } catch {
      throw new InternalServerErrorException('Mağaza kimlik bilgileri okunamadı');
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('apiKey' in parsed) ||
      typeof parsed.apiKey !== 'string' ||
      !parsed.apiKey ||
      !('apiSecret' in parsed) ||
      typeof parsed.apiSecret !== 'string' ||
      !parsed.apiSecret
    ) {
      throw new InternalServerErrorException('Mağaza kimlik bilgileri okunamadı');
    }

    return { apiKey: parsed.apiKey, apiSecret: parsed.apiSecret };
  }
}
