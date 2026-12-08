import { randomUUID } from 'node:crypto';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  BadRequestException,
  HttpException,
  Logger,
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
  private readonly stockCheckLogger = new Logger(MarketplaceConnectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sensitiveData: SensitiveDataService,
    private readonly productImport: ProductImportService,
  ) {}

  createTrendyolConnection(
    user: { role: Role; companyId: string },
    input: { externalStoreId: string; apiKey: string; apiSecret: string },
  ) {
    return this.createConnection(user, MarketplaceProvider.TRENDYOL, 'Trendyol', input);
  }

  listTrendyolConnections(user: { role: Role; companyId: string }) {
    return this.listConnections(user, MarketplaceProvider.TRENDYOL);
  }

  createN11Connection(
    user: { role: Role; companyId: string },
    input: { externalStoreId: string; apiKey: string; apiSecret: string },
  ) {
    return this.createConnection(user, MarketplaceProvider.N11, 'n11', input);
  }

  listN11Connections(user: { role: Role; companyId: string }) {
    return this.listConnections(user, MarketplaceProvider.N11);
  }

  private async createConnection(
    user: { role: Role; companyId: string },
    provider: MarketplaceProvider,
    label: string,
    input: { externalStoreId: string; apiKey: string; apiSecret: string },
  ) {
    await this.productImport.assertImportAccess(user);

    const externalStoreId = input.externalStoreId.trim();
    const apiKey = input.apiKey.trim();
    const apiSecret = input.apiSecret.trim();

    if (!/^[1-9][0-9]{0,19}$/.test(externalStoreId)) {
      throw new BadRequestException(`Geçerli bir ${label} satıcı numarası girin`);
    }

    if (!apiKey || !apiSecret || apiKey.length > 512 || apiSecret.length > 512) {
      throw new BadRequestException(`${label} API anahtarı ve gizli anahtarı geçersiz`);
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
          provider,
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
        throw new ConflictException(`Bu ${label} mağazası zaten kayıtlı`);
      }

      throw new InternalServerErrorException(`${label} mağazası kaydedilemedi`);
    }
  }

  private async listConnections(
    user: { role: Role; companyId: string },
    provider: MarketplaceProvider,
  ) {
    await this.productImport.assertImportAccess(user);

    return this.prisma.marketplaceConnection.findMany({
      where: {
        sellerId: user.companyId,
        provider,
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

  async verifyN11Connection(
    user: { role: Role; companyId: string },
    connectionId: string,
  ) {
    const { items } = await this.fetchN11Products(user, connectionId, 0, 1);
    return items.length
      ? { verified: true }
      : { verified: false, reason: 'NO_PRODUCTS' };
  }

  async listN11Products(
    user: { role: Role; companyId: string },
    connectionId: string,
    page: number,
  ) {
    if (!Number.isSafeInteger(page) || page < 0 || page > 499) {
      throw new BadRequestException('Geçersiz ürün sayfası');
    }

    const size = 20;
    const { items, totalPages } = await this.fetchN11Products(
      user, connectionId, page, size,
    );
    return { page, items, hasMore: page < 499 && page + 1 < totalPages };
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async runDueStockChecks() {
    const now = new Date();
    const due = await this.prisma.marketplaceStockCheck.findMany({
      where: {
        isActive: true,
        nextCheckAt: { lte: now },
        OR: [{ lockExpiresAt: null }, { lockExpiresAt: { lte: now } }],
        connection: {
          provider: { in: [MarketplaceProvider.N11, MarketplaceProvider.TRENDYOL] },
        },
      },
      orderBy: [{ nextCheckAt: 'asc' }, { connectionId: 'asc' }],
      take: 5,
      select: {
        connectionId: true,
        intervalMinutes: true,
        nextCheckAt: true,
        connection: { select: { sellerId: true, provider: true } },
      },
    });

    for (const check of due) {
      const token = randomUUID();
      const startedAt = new Date();
      const where = {
        connectionId: check.connectionId,
        isActive: true,
        nextCheckAt: check.nextCheckAt,
        intervalMinutes: check.intervalMinutes,
      };

      try {
        const claimed = await this.prisma.marketplaceStockCheck.updateMany({
          where: {
            ...where,
            OR: [{ lockExpiresAt: null }, { lockExpiresAt: { lte: startedAt } }],
          },
          data: {
            lockToken: token,
            lockExpiresAt: new Date(startedAt.getTime() + 60_000),
            lastAttemptAt: startedAt,
          },
        });
        if (claimed.count !== 1) continue;

        const owned = { ...where, lockToken: token };
        const nextCheckAt = () =>
          new Date(Date.now() + check.intervalMinutes * 60_000);

        try {
          const result = await this.collectStockCheckResult(
            check.connectionId,
            check.connection,
            async () => {
              const current = new Date();
              const renewed = await this.prisma.marketplaceStockCheck.updateMany({
                where: { ...owned, lockExpiresAt: { gt: current } },
                data: { lockExpiresAt: new Date(current.getTime() + 60_000) },
              });
              return renewed.count === 1;
            },
          );
          if (result) {
            await this.prisma.marketplaceStockCheck.updateMany({
              where: { ...owned, lockExpiresAt: { gt: new Date() } },
              data: {
                lastCheckedAt: new Date(),
                lastErrorCode: null,
                lastResult: result,
                nextCheckAt: nextCheckAt(),
              },
            });
          }
        } catch (error) {
          const status = error instanceof HttpException ? error.getStatus() : null;
          await this.prisma.marketplaceStockCheck.updateMany({
            where: { ...owned, lockExpiresAt: { gt: new Date() } },
            data: {
              lastErrorCode: status === null ? 'CHECK_FAILED' : `HTTP_${status}`,
              nextCheckAt: nextCheckAt(),
            },
          });
        } finally {
          await this.prisma.marketplaceStockCheck.updateMany({
            where: { connectionId: check.connectionId, lockToken: token },
            data: { lockToken: null, lockExpiresAt: null },
          });
        }
      } catch {
        this.stockCheckLogger.warn('Mağaza stok kontrolü durumu kaydedilemedi.');
      }
    }
  }

  private async collectStockCheckResult(
    connectionId: string,
    connection: { sellerId: string; provider: MarketplaceProvider },
    renewLease: () => Promise<boolean>,
  ) {
    const user = { role: Role.SELLER, companyId: connection.sellerId };
    await this.productImport.assertImportAccess(user);

    const isN11 = connection.provider === MarketplaceProvider.N11;
    const imported = await this.prisma.productImportRow.findMany({
      where: {
        action: 'NEW',
        processedAt: { not: null },
        productId: { not: null },
        job: { source: 'API', sellerId: user.companyId },
        AND: [
          { rawData: { path: ['marketplaceOrigin', 'connectionId'], equals: connectionId } },
          { rawData: { path: ['marketplaceOrigin', 'provider'], equals: connection.provider } },
        ],
      },
      distinct: ['productId'],
      select: { productId: true },
    });
    const productIds = imported.flatMap(({ productId }) => productId ? [productId] : []);
    const products = await this.prisma.product.findMany({
      where: {
        id: { in: productIds },
        sellerId: user.companyId,
        archivedAt: null,
        isApproved: true,
        marketplaceRejectedAt: null,
        variants: isN11 ? { none: {} } : { some: { isActive: true } },
      },
      select: { id: true, title: true },
      orderBy: { id: 'asc' },
    });

    const differences: Array<{
      productId: string;
      title: string;
      variantId: string | null;
      variantName: string | null;
      currentStock: number | null;
      sourceStock: number;
      reservedQuantity: number;
      difference: number | null;
      belowReservation: boolean;
    }> = [];
    let checkedItems = 0;
    let differenceCount = 0;
    let unavailableCount = 0;

    for (const product of products) {
      if (!(await renewLease())) return null;

      const rows = isN11
        ? [{ ...await this.previewN11Stock(user, product.id), variantId: null, name: null }]
        : (await this.previewTrendyolStock(user, product.id)).variants;

      for (const row of rows) {
        if (row.sourceStock === null) {
          unavailableCount += 1;
          continue;
        }

        checkedItems += 1;
        if (row.difference === 0 && row.belowReservation !== true) continue;

        differenceCount += 1;
        if (differences.length < 50) {
          differences.push({
            productId: product.id,
            title: product.title,
            variantId: row.variantId,
            variantName: row.name,
            currentStock: row.currentStock,
            sourceStock: row.sourceStock,
            reservedQuantity: row.reservedQuantity,
            difference: row.difference,
            belowReservation: row.belowReservation === true,
          });
        }
      }
    }

    return { checkedProducts: products.length, checkedItems, differenceCount, unavailableCount, differences };
  }

  async createStockDifferencePreview(
    user: { role: Role; companyId: string },
    connectionId: string,
    input: { checkedAt?: unknown; rowIndexes?: unknown },
  ) {
    const { checkedAt, rowIndexes } = input ?? {};
    if (
      typeof checkedAt !== 'string' ||
      !Array.isArray(rowIndexes) ||
      rowIndexes.length < 1 ||
      rowIndexes.length > 50 ||
      new Set(rowIndexes).size !== rowIndexes.length
    ) {
      throw new BadRequestException('Önizleme için geçerli stok farkı satırları seçin');
    }

    const settings = await this.getStockCheckSettings(user, connectionId);
    const result = settings.lastResult;
    if (
      settings.lastCheckedAt?.toISOString() !== checkedAt ||
      !result || typeof result !== 'object' || Array.isArray(result) ||
      !Array.isArray(result.differences)
    ) {
      throw new BadRequestException(
        'Stok karşılaştırması değişti veya bulunamadı. Sonucu yenileyin.',
      );
    }

    const differences = result.differences;
    const expected = new Map<string, {
      currentStock: number | null;
      reservedQuantity: number;
    }>();
    const rows = rowIndexes.map((index: unknown) => {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 ||
          index >= differences.length) {
        throw new BadRequestException('Seçilen stok farkı satırı bulunamadı');
      }

      const row = differences[index];
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new BadRequestException('Seçilen stok farkı satırı geçersiz');
      }

      const { productId, variantId, sourceStock, currentStock, reservedQuantity } = row;
      if (
        typeof productId !== 'string' ||
        (variantId !== null && typeof variantId !== 'string') ||
        typeof sourceStock !== 'number' ||
        (currentStock !== null && typeof currentStock !== 'number') ||
        typeof reservedQuantity !== 'number'
      ) {
        throw new BadRequestException(
          'Seçilen satır güncelleme için gerekli bilgileri içermiyor. Yeni stok kontrolü bekleyin.',
        );
      }

      expected.set(JSON.stringify([productId, variantId]), {
        currentStock: typeof currentStock === 'number' ? currentStock : null,
        reservedQuantity,
      });
      return {
        productId,
        ...(variantId !== null ? { variantId } : {}),
        stockQuantity: sourceStock,
      };
    });

    return this.productImport.createStockPricePreview(user, { rows }, expected);
  }

  async getStockCheckSettings(
    user: { role: Role; companyId: string },
    connectionId: string,
  ) {
    await this.productImport.assertImportAccess(user);

    const connection = await this.prisma.marketplaceConnection.findFirst({
      where: {
        id: connectionId,
        sellerId: user.companyId,
        provider: { in: [MarketplaceProvider.N11, MarketplaceProvider.TRENDYOL] },
      },
      select: {
        id: true,
        stockCheck: {
          select: {
            connectionId: true,
            isActive: true,
            intervalMinutes: true,
            nextCheckAt: true,
            lastCheckedAt: true,
            lastAttemptAt: true,
            lastErrorCode: true,
            lastResult: true,
          },
        },
      },
    });
    if (!connection) {
      throw new NotFoundException('Pazaryeri mağaza bağlantısı bulunamadı');
    }

    return connection.stockCheck ?? {
      connectionId: connection.id,
      isActive: false,
      intervalMinutes: 60,
      nextCheckAt: null,
      lastCheckedAt: null,
      lastAttemptAt: null,
      lastErrorCode: null,
      lastResult: null,
    };
  }

  async setStockCheckSettings(
    user: { role: Role; companyId: string },
    connectionId: string,
    input: { isActive: boolean; intervalMinutes: number },
  ) {
    await this.productImport.assertImportAccess(user);

    const { isActive, intervalMinutes } = input;
    if (
      typeof isActive !== 'boolean' ||
      !Number.isInteger(intervalMinutes) ||
      intervalMinutes < 30 ||
      intervalMinutes > 1440
    ) {
      throw new BadRequestException('Stok kontrolü aralığı 30–1440 dakika olmalıdır');
    }

    const connection = await this.prisma.marketplaceConnection.findFirst({
      where: {
        id: connectionId,
        sellerId: user.companyId,
        provider: { in: [MarketplaceProvider.N11, MarketplaceProvider.TRENDYOL] },
      },
      select: { id: true },
    });
    if (!connection) {
      throw new NotFoundException('Pazaryeri mağaza bağlantısı bulunamadı');
    }

    const settings = {
      isActive,
      intervalMinutes,
      nextCheckAt: isActive ? new Date(Date.now() + intervalMinutes * 60_000) : null,
    };

    return this.prisma.marketplaceStockCheck.upsert({
      where: { connectionId: connection.id },
      create: { connectionId: connection.id, ...settings },
      update: settings,
      select: {
        connectionId: true,
        isActive: true,
        intervalMinutes: true,
        nextCheckAt: true,
        lastCheckedAt: true,
        lastAttemptAt: true,
        lastErrorCode: true,
        lastResult: true,
      },
    });
  }

  async previewN11Stock(
    user: { role: Role; companyId: string },
    productId: string,
  ) {
    const { product, connectionId, externalProductId } =
      await this.getN11StockTarget(user, productId);
    const { items } = await this.fetchN11Products(
      user, connectionId, 0, 1, externalProductId,
    );
    const source = items.find((item) => item.externalProductId === externalProductId);
    if (!source) {
      throw new NotFoundException('Eşleşen ürün n11 mağazasında bulunamadı');
    }

    const sourceStock = source.sourceStock !== null && source.sourceStock <= 2147483647
      ? source.sourceStock : null;
    return {
      productId: product.id,
      sourceStock,
      currentStock: product.stockQuantity,
      reservedQuantity: product.reservedQuantity,
      difference: sourceStock === null || product.stockQuantity === null
        ? null : sourceStock - product.stockQuantity,
      belowReservation: sourceStock === null
        ? null : sourceStock < product.reservedQuantity,
    };
  }

  async updateN11Stock(
    user: { role: Role; companyId: string },
    productId: string,
    input: {
      expectedStock: number | null;
      expectedReservedQuantity: number;
      newTotalStock: number;
    },
  ) {
    const { expectedStock, expectedReservedQuantity, newTotalStock } = input;
    const validQuantity = (value: number) =>
      Number.isInteger(value) && value >= 0 && value <= 2147483647;

    if (
      (expectedStock !== null && !validQuantity(expectedStock)) ||
      !validQuantity(expectedReservedQuantity) ||
      !validQuantity(newTotalStock)
    ) {
      throw new BadRequestException('Stok ve rezervasyon değerleri geçersiz');
    }

    const { product, connectionId } = await this.getN11StockTarget(user, productId);
    const connection = await this.prisma.marketplaceConnection.findFirst({
      where: { id: connectionId, sellerId: user.companyId, provider: MarketplaceProvider.N11 },
      select: { id: true },
    });
    if (!connection) {
      throw new NotFoundException('n11 mağaza kaydı bulunamadı');
    }
    if (
      product.stockQuantity !== expectedStock ||
      product.reservedQuantity !== expectedReservedQuantity
    ) {
      throw new ConflictException('Stok veya rezervasyon değişti. Önizlemeyi yenileyin.');
    }
    if (newTotalStock < expectedReservedQuantity) {
      throw new BadRequestException('Toplam stok siparişlere ayrılan adedin altında olamaz');
    }

    const updated = await this.prisma.product.updateMany({
      where: {
        id: product.id,
        sellerId: user.companyId,
        archivedAt: null,
        isApproved: true,
        marketplaceRejectedAt: null,
        variants: { none: {} },
        stockQuantity: expectedStock,
        reservedQuantity: expectedReservedQuantity,
      },
      data: { stockQuantity: newTotalStock },
    });
    if (updated.count !== 1) {
      throw new ConflictException('Ürün, stok veya rezervasyon değişti. Önizlemeyi yenileyin.');
    }

    return {
      productId: product.id,
      stockQuantity: newTotalStock,
      reservedQuantity: expectedReservedQuantity,
      availableStock: newTotalStock - expectedReservedQuantity,
    };
  }

  private async getN11StockTarget(
    user: { role: Role; companyId: string },
    productId: string,
  ) {
    await this.productImport.assertImportAccess(user);

    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        sellerId: user.companyId,
        archivedAt: null,
        isApproved: true,
        marketplaceRejectedAt: null,
      },
      select: {
        id: true,
        stockQuantity: true,
        reservedQuantity: true,
        _count: { select: { variants: true } },
      },
    });
    if (!product) {
      throw new NotFoundException('Onaylı Nex ürünü bulunamadı');
    }
    if (product._count.variants > 0) {
      throw new BadRequestException('Bu stok önizlemesi varyantsız ürünler için kullanılabilir');
    }

    const origins = await this.prisma.productImportRow.findMany({
      where: {
        productId: product.id,
        action: 'NEW',
        processedAt: { not: null },
        job: { source: 'API', sellerId: user.companyId },
      },
      select: { rawData: true },
      take: 2,
    });

    const raw = this.asRecord(origins[0]?.rawData);
    const origin = this.asRecord(raw?.marketplaceOrigin);
    const externalProductId = this.readN11Identifier(origin?.externalProductId);
    const connectionId = origin?.connectionId;
    if (
      origins.length !== 1 ||
      origin?.provider !== MarketplaceProvider.N11 ||
      typeof connectionId !== 'string' ||
      !connectionId.trim() ||
      !externalProductId
    ) {
      throw new NotFoundException('Bu ürün için doğrulanabilir n11 bağlantısı bulunamadı');
    }

    return { product, connectionId, externalProductId };
  }

  async previewN11Product(
    user: { role: Role; companyId: string },
    connectionId: string,
    externalProductId: string,
    input: {
      sku: string;
      categoryPath: string;
      unitType: string;
      moq: number;
      basePrice: number;
      stockQuantity: number;
      attributes?: Array<{ attributeCode: string; value: string }>;
    },
  ) {
    if (!/^[1-9][0-9]{0,19}$/.test(externalProductId)) {
      throw new BadRequestException('Geçersiz n11 ürün numarası');
    }

    const { items } = await this.fetchN11Products(
      user, connectionId, 0, 1, externalProductId,
    );
    const product = items.find((item) => item.externalProductId === externalProductId);
    if (!product) {
      throw new NotFoundException('Seçilen ürün n11 mağazasında bulunamadı');
    }

    const sku = input.sku.trim().toUpperCase();
    const attributes = input.attributes?.map((attribute, index) => ({
      rowNumber: index + 1,
      raw: {
        parentSku: sku,
        attributeCode: attribute.attributeCode.trim(),
        value: attribute.value.trim(),
      },
    }));

    return this.productImport.createMarketplacePreview(user, {
      sourceLabel: `n11 · Ürün ${externalProductId}`,
      marketplaceOrigin: {
        provider: MarketplaceProvider.N11,
        connectionId,
        externalProductId,
      },
      title: product.title,
      description: product.description,
      barcode: product.barcode ?? undefined,
      sku,
      categoryPath: input.categoryPath,
      unitType: input.unitType,
      moq: input.moq,
      basePrice: input.basePrice,
      stockQuantity: input.stockQuantity,
      ...(attributes?.length ? { relatedRows: { attributes } } : {}),
    });
  }

  private async fetchN11Products(
    user: { role: Role; companyId: string },
    connectionId: string,
    page: number,
    size: number,
    externalProductId?: string,
  ) {
    await this.productImport.assertImportAccess(user);
    const connection = await this.prisma.marketplaceConnection.findFirst({
      where: {
        id: connectionId,
        sellerId: user.companyId,
        provider: MarketplaceProvider.N11,
      },
      select: { externalStoreId: true, encryptedCredentials: true },
    });

    if (!connection) {
      throw new NotFoundException('n11 mağaza kaydı bulunamadı');
    }

    const { apiKey, apiSecret } = this.readMarketplaceCredentials(
      connection.encryptedCredentials,
    );
    const url = new URL('https://api.n11.com/ms/product-query');
    url.searchParams.set('page', String(page));
    url.searchParams.set('size', String(size));
    url.searchParams.set('sender', 'ALL');
    if (externalProductId) url.searchParams.set('id', externalProductId);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { appKey: apiKey, appSecret: apiSecret, Accept: 'application/json' },
      });
    } catch {
      throw new BadGatewayException('n11 bağlantısı kurulamadı');
    }

    if (response.status === 401 || response.status === 403) {
      throw new BadRequestException('n11 erişimi reddetti. API bilgilerini kontrol edin');
    }
    if (response.status === 429) {
      throw new ServiceUnavailableException('n11 istek sınırına ulaşıldı. Bir süre sonra tekrar deneyin');
    }
    if (!response.ok) {
      throw new BadGatewayException('n11 ürün sorgusu tamamlanamadı');
    }

    const body = this.asRecord(await response.json().catch(() => null));
    if (
      !body ||
      !Array.isArray(body.content) ||
      typeof body.totalPages !== 'number' ||
      !Number.isSafeInteger(body.totalPages) ||
      body.totalPages < 0
    ) {
      throw new BadGatewayException('n11 geçersiz bir ürün listesi yanıtı verdi');
    }

    const items = body.content.map((entry: unknown) => {
      const product = this.asRecord(entry);
      const externalProductId = this.readN11Identifier(product?.n11ProductId);
      const externalStoreId = this.readN11Identifier(product?.sellerId);
      if (!product || !externalProductId || !externalStoreId ||
          typeof product.title !== 'string' || !product.title.trim()) {
        throw new BadGatewayException('n11 geçersiz ürün bilgisi verdi');
      }
      if (externalStoreId !== connection.externalStoreId) {
        throw new BadRequestException('n11 mağaza numarası API bilgileriyle eşleşmiyor');
      }

      const { stockCode, barcode, quantity, salePrice, currencyType } = product;
      return {
        externalProductId,
        title: product.title,
        ...(externalProductId && typeof product.description === 'string'
          ? { description: product.description } : {}),
        stockCode: typeof stockCode === 'string' ? stockCode : null,
        barcode: typeof barcode === 'string' ? barcode : null,
        sourceStock: typeof quantity === 'number' &&
          Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : null,
        sourceSalePrice: typeof salePrice === 'number' &&
          Number.isFinite(salePrice) && salePrice >= 0 ? salePrice : null,
        currency: typeof currencyType === 'string' ? currencyType : null,
      };
    });

    return { items, totalPages: body.totalPages };
  }

  private readN11Identifier(value: unknown): string | null {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
      return String(value);
    }
    return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)
      ? value : null;
  }

  async verifyTrendyolConnection(
    user: { role: Role; companyId: string },
    connectionId: string,
  ) {
    await this.fetchTrendyolProducts(user, connectionId, 0, 1);
    return { verified: true };
  }

  async previewTrendyolStock(
    user: { role: Role; companyId: string },
    productId: string,
  ) {
    const { product, connectionId, externalProductId } =
      await this.getTrendyolStockTarget(user, productId);

    const body = await this.fetchTrendyolProducts(
      user, connectionId, 0, 1, externalProductId,
    );
    const matches = body.content.map((entry) => this.asRecord(entry))
      .filter((entry) => entry?.contentId === Number(externalProductId));
    if (matches.length !== 1) {
      throw new NotFoundException('Eşleşen ürün Trendyol mağazasında bulunamadı');
    }

    const sourceVariants = matches[0]?.variants;
    if (!Array.isArray(sourceVariants)) {
      throw new BadGatewayException('Trendyol geçersiz varyant bilgisi verdi');
    }

    const stockByBarcode = new Map<string, number | null>();
    const duplicateSourceBarcodes = new Set<string>();
    for (const entry of sourceVariants) {
      const variant = this.asRecord(entry);
      const barcode = typeof variant?.barcode === 'string' ? variant.barcode.trim() : '';
      if (!barcode) continue;
      if (stockByBarcode.has(barcode)) duplicateSourceBarcodes.add(barcode);
      const stock = this.asRecord(variant?.stock)?.quantity;
      stockByBarcode.set(barcode, typeof stock === 'number' &&
        Number.isSafeInteger(stock) && stock >= 0 && stock <= 2147483647
        ? stock : null);
    }

    const localCounts = new Map<string, number>();
    for (const variant of product.variants) {
      const barcode = variant.barcode?.trim();
      if (barcode) localCounts.set(barcode, (localCounts.get(barcode) ?? 0) + 1);
    }

    return {
      productId: product.id,
      variants: product.variants.map((variant) => {
        const barcode = variant.barcode?.trim() || null;
        const matched = barcode !== null &&
          localCounts.get(barcode) === 1 &&
          !duplicateSourceBarcodes.has(barcode) &&
          stockByBarcode.has(barcode);
        const sourceStock = matched && barcode ? stockByBarcode.get(barcode) ?? null : null;

        return {
          variantId: variant.id,
          name: variant.name,
          barcode,
          matched,
          currentStock: variant.stockQuantity,
          sourceStock,
          reservedQuantity: variant.reservedQuantity,
          difference: sourceStock === null || variant.stockQuantity === null
            ? null : sourceStock - variant.stockQuantity,
          belowReservation: sourceStock === null
            ? null : sourceStock < variant.reservedQuantity,
        };
      }),
    };
  }

  async updateTrendyolStock(
    user: { role: Role; companyId: string },
    productId: string,
    variantId: string,
    input: {
      expectedBarcode: string;
      expectedStock: number | null;
      expectedReservedQuantity: number;
      newTotalStock: number;
    },
  ) {
    const { expectedBarcode, expectedStock, expectedReservedQuantity, newTotalStock } = input;
    const validQuantity = (value: number) =>
      Number.isInteger(value) && value >= 0 && value <= 2147483647;

    if (
      typeof expectedBarcode !== 'string' ||
      !expectedBarcode.trim() ||
      expectedBarcode.length > 100 ||
      (expectedStock !== null && !validQuantity(expectedStock)) ||
      !validQuantity(expectedReservedQuantity) ||
      !validQuantity(newTotalStock)
    ) {
      throw new BadRequestException('Barkod, stok veya rezervasyon değeri geçersiz');
    }

    const { product, connectionId } = await this.getTrendyolStockTarget(user, productId);
    const variant = product.variants.find((item) => item.id === variantId);
    if (!variant) {
      throw new NotFoundException('Aktif Nex varyantı bulunamadı');
    }

    const connection = await this.prisma.marketplaceConnection.findFirst({
      where: {
        id: connectionId,
        sellerId: user.companyId,
        provider: MarketplaceProvider.TRENDYOL,
      },
      select: { id: true },
    });
    if (!connection) {
      throw new NotFoundException('Trendyol mağaza kaydı bulunamadı');
    }

    if (
      variant.barcode?.trim() !== expectedBarcode ||
      variant.stockQuantity !== expectedStock ||
      variant.reservedQuantity !== expectedReservedQuantity
    ) {
      throw new ConflictException('Varyant, stok veya rezervasyon değişti. Önizlemeyi yenileyin.');
    }
    if (newTotalStock < expectedReservedQuantity) {
      throw new BadRequestException('Toplam stok siparişlere ayrılan adedin altında olamaz');
    }

    const updated = await this.prisma.productVariant.updateMany({
      where: {
        id: variantId,
        productId: product.id,
        isActive: true,
        barcode: variant.barcode,
        stockQuantity: expectedStock,
        reservedQuantity: expectedReservedQuantity,
        product: {
          sellerId: user.companyId,
          archivedAt: null,
          isApproved: true,
          marketplaceRejectedAt: null,
        },
      },
      data: { stockQuantity: newTotalStock },
    });
    if (updated.count !== 1) {
      throw new ConflictException('Varyant, stok veya rezervasyon değişti. Önizlemeyi yenileyin.');
    }

    return {
      productId: product.id,
      variantId,
      stockQuantity: newTotalStock,
      reservedQuantity: expectedReservedQuantity,
      availableStock: newTotalStock - expectedReservedQuantity,
    };
  }

  private async getTrendyolStockTarget(
    user: { role: Role; companyId: string },
    productId: string,
  ) {
    await this.productImport.assertImportAccess(user);

    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        sellerId: user.companyId,
        archivedAt: null,
        isApproved: true,
        marketplaceRejectedAt: null,
      },
      select: {
        id: true,
        variants: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            name: true,
            barcode: true,
            stockQuantity: true,
            reservedQuantity: true,
          },
        },
      },
    });
    if (!product) {
      throw new NotFoundException('Onaylı Nex ürünü bulunamadı');
    }
    if (!product.variants.length) {
      throw new BadRequestException('Stok önizlemesi için aktif bir Nex varyantı gerekli');
    }

    const rows = await this.prisma.productImportRow.findMany({
      where: {
        productId: product.id,
        action: 'NEW',
        processedAt: { not: null },
        job: { source: 'API', sellerId: user.companyId },
      },
      select: { rawData: true },
      take: 2,
    });
    const origin = this.asRecord(this.asRecord(rows[0]?.rawData)?.marketplaceOrigin);
    const { connectionId, externalProductId } = origin ?? {};
    if (
      rows.length !== 1 ||
      origin?.provider !== MarketplaceProvider.TRENDYOL ||
      typeof connectionId !== 'string' ||
      !connectionId.trim() ||
      typeof externalProductId !== 'string' ||
      !/^[1-9][0-9]{0,15}$/.test(externalProductId) ||
      !Number.isSafeInteger(Number(externalProductId))
    ) {
      throw new NotFoundException('Bu ürün için doğrulanabilir Trendyol bağlantısı bulunamadı');
    }

    return { product, connectionId, externalProductId };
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

    const credentials = this.readMarketplaceCredentials(connection.encryptedCredentials);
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

  private readMarketplaceCredentials(encryptedCredentials: string) {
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
