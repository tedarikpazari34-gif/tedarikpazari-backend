import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request = require('supertest');
import { AdminController } from '../src/admin/admin.controller';
import { AdminService } from '../src/admin/admin.service';
import { AiService } from '../src/ai/ai.service';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { SensitiveDataService } from '../src/common/security/sensitive-data.service';
import { ChatGateway } from '../src/chat/chat.gateway';
import { MailService } from '../src/mail/mail.service';
import { NotificationController } from '../src/notification/notification.controller';
import { NotificationService } from '../src/notification/notification.service';
import { OrderController } from '../src/order/order.controller';
import { OrderService } from '../src/order/order.service';
import { IyzicoService } from '../src/payments/iyzico.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PushService } from '../src/push/push.service';
import { PrismaService as ProductPrismaService } from '../src/prisma.service';
import { MarketplaceConnectionController } from '../src/product/marketplace-connection.controller';
import { MarketplaceConnectionService } from '../src/product/marketplace-connection.service';
import { ProductCatalogService } from '../src/product/product-catalog.service';
import { ProductController } from '../src/product/product.controller';
import { ProductImportService } from '../src/product/product-import.service';
import { ProductRevisionService } from '../src/product/product-revision.service';
import { ProductService } from '../src/product/product.service';
import { ProductXmlFeedService } from '../src/product/product-xml-feed.service';

import { VerificationService } from '../src/verification/verification.service';

jest.setTimeout(30000);

describe.each([
  ['TRENDYOL', 'onay'],
  ['TRENDYOL', 'ret'],
  ['N11', 'onay'],
  ['N11', 'ret'],
] as const)('Izole pazaryeri aktarimi HTTP E2E | %s | %s', (provider, decision) => {
  const isN11 = provider === 'N11';
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let isolated = false;
  let connectionId: string | undefined;
  let jobId: string | undefined;
  const stockPriceJobIds: string[] = [];
  const runId = randomUUID();
  const sku = `NEX-E2E-${runId.toUpperCase()}`;
  const title = `Nex E2E ${provider} ürünü ${runId}`;
  const sellerId = 'nex-e2e-company-seller';
  const sellerUserId = 'nex-e2e-user-seller';
  const approvalMessage = `${title} yönetici tarafından onaylandı.`;
  const storeId = `${Date.now()}${decision === 'onay' ? 1 : 2}`;
  const barcode = decision === 'onay' ? '8690000000001' : '8690000000002';
  const rejectionReason = `Test ret gerekçesi ${runId}`;
  const connectionsPath = `/api/seller/marketplace-connections/${isN11 ? 'n11' : 'trendyol'}`;
  const jobsPath = '/api/products/bulk-import/jobs';

  beforeAll(async () => {
    const rawUrl = process.env.NEX_MARKETPLACE_TEST_DATABASE_URL;
    if (!rawUrl) throw new Error('Izole pazaryeri test baglantisi gerekli');
    const url = new URL(rawUrl);
    const socket = url.searchParams.get('host') ?? '';
    if (
      url.protocol !== 'postgresql:' || url.hostname !== 'localhost' ||
      url.port !== '55491' || url.username !== 'nex_marketplace_test' ||
      url.pathname !== '/nex_marketplace_e2e' ||
      !/^\/tmp\/nex-mp-e2e-[a-z0-9_]+\/socket$/.test(socket)
    ) {
      throw new Error('Izole pazaryeri test baglantisi gecersiz');
    }

    prisma = new PrismaService({ datasources: { db: { url: rawUrl } } });
    const [identity] = await prisma.$queryRaw<Array<{
      name: string; username: string; port: string; unix: boolean; listeners: string;
    }>>`
      SELECT current_database() AS name, current_user AS username,
             current_setting('port') AS port, inet_server_addr() IS NULL AS unix,
             current_setting('listen_addresses') AS listeners
    `;
    if (
      identity?.name !== 'nex_marketplace_e2e' ||
      identity.username !== 'nex_marketplace_test' || identity.port !== '55491' ||
      !identity.unix || identity.listeners !== ''
    ) {
      throw new Error('Izole pazaryeri test veritabani kimligi eslesmedi');
    }
    isolated = true;

    const fixtureAccounts = [
      { suffix: 'seller', role: 'SELLER' },
      { suffix: 'other-seller', role: 'SELLER' },
      { suffix: 'buyer', role: 'BUYER' },
      { suffix: 'admin', role: 'ADMIN' },
    ] as const;

    await prisma.$transaction(async (tx) => {
      await tx.company.createMany({
        data: fixtureAccounts.map(({ suffix, role }) => ({
          id: `nex-e2e-company-${suffix}`,
          name: `Nex E2E ${suffix}`,
          role,
          status: 'APPROVED',
          verified: true,
        })),
        skipDuplicates: true,
      });

      await tx.user.createMany({
        data: fixtureAccounts.map(({ suffix, role }) => ({
          id: `nex-e2e-user-${suffix}`,
          companyId: `nex-e2e-company-${suffix}`,
          email: `${suffix}@nex-e2e.test`,
          emailVerified: true,
          password: 'fixture-login-disabled',
          role,
        })),
        skipDuplicates: true,
      });

      await tx.category.upsert({
        where: { id: 'nex-e2e-category-marketplace' },
        update: {},
        create: {
          id: 'nex-e2e-category-marketplace',
          name: 'Nex E2E Pazaryeri',
        },
      });
    });

    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const upstream = new URL(String(input));
      if (isN11) {
        if (
          upstream.origin !== 'https://api.n11.com' ||
          upstream.pathname !== '/ms/product-query' ||
          upstream.searchParams.get('id') !== '42' ||
          init?.method !== 'GET'
        ) {
          throw new Error('Beklenmeyen n11 isteği');
        }
        const headers = new Headers(init.headers);
        if (headers.get('appKey') !== 'fake-key' || headers.get('appSecret') !== 'fake-secret') {
          throw new Error('Sahte n11 anahtarları eşleşmedi');
        }
        return new Response(JSON.stringify({
          content: [{
            n11ProductId: 42,
            sellerId: storeId,
            title,
            description: 'Test ürünü',
            stockCode: sku,
            quantity: 999,
            salePrice: 450,
            currencyType: 'TRY',
          }],
          totalPages: 1,
        }));
      }

      if (
        upstream.origin !== 'https://apigw.trendyol.com' ||
        upstream.pathname !== `/integration/product/sellers/${storeId}/products/approved` ||
        init?.method !== 'GET'
      ) {
        throw new Error('Beklenmeyen dis istek');
      }
      return new Response(JSON.stringify({
        content: [{
          contentId: 42,
          title,
          description: 'Test ürünü',
          variants: [{
            barcode,
            attributes: [{ attributeValue: 'Mavi' }],
            stock: { quantity: 999 },
            price: { salePrice: 450 },
          }],
        }],
      }));
    });

    const module = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [
        MarketplaceConnectionController,
        ProductController,
        AdminController,
        NotificationController,
        OrderController,
      ],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ProductPrismaService, useExisting: PrismaService },
        { provide: AiService, useValue: {} },
        ProductService,
        AdminService,
        { provide: VerificationService, useValue: {} },
        NotificationService,
        OrderService,
        { provide: ChatGateway, useValue: {} },
        { provide: PushService, useValue: {} },
        { provide: MailService, useValue: {} },
        { provide: IyzicoService, useValue: {} },
        { provide: ProductXmlFeedService, useValue: {} },
        ProductCatalogService,
        ProductImportService,
        ProductRevisionService,
        MarketplaceConnectionService,
        SensitiveDataService,
        JwtStrategy,
      ],
    }).compile();

    jest.spyOn(module.get(NotificationService), 'createNotification').mockResolvedValue(null as never);
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    try {
      if (isolated && prisma) {
        await prisma.$transaction(async tx => {
          await tx.notification.deleteMany({
            where: {
              userId: sellerUserId,
              OR: [
                { message: approvalMessage },
                { message: { contains: rejectionReason } },
              ],
            },
          });
          if (jobId) await tx.productImportJob.deleteMany({ where: { id: jobId, sellerId } });
          await tx.productImportJob.deleteMany({ where: { id: { in: stockPriceJobIds }, sellerId } });
          await tx.order.deleteMany({ where: { sellerId, product: { sellerId, sku } } });
          await tx.product.deleteMany({ where: { sellerId, sku } });
          await tx.marketplaceConnection.deleteMany({
            where: { sellerId, externalStoreId: storeId, provider },
          });
        });
      }
    } finally {
      jest.restoreAllMocks();
      try {
        await app?.close();
      } finally {
        await prisma?.$disconnect();
      }
    }
  });

  const tokenFor = async (userId: string) => {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.length < 64) throw new Error('Test JWT anahtari gerekli');
    const user = await prisma!.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, sessionVersion: true },
    });
    return new JwtService({ secret }).sign(
      { sub: user.id, sessionVersion: user.sessionVersion },
      { expiresIn: '5m' },
    );
  };

  it('aktarimdan sonra yonetici karari, satici bildirimi ve alici gorunurlugu dogrulanir', async () => {
    const bearer = await tokenFor(sellerUserId);
    const adminBearer = await tokenFor('nex-e2e-user-admin');
    const buyerBearer = await tokenFor('nex-e2e-user-buyer');
    const http = request(app!.getHttpServer());

    const connection = await http.post(connectionsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ externalStoreId: storeId, apiKey: 'fake-key', apiSecret: 'fake-secret' })
      .expect(201);
    expect(connection.body).toMatchObject({ provider, externalStoreId: storeId });
    expect(connection.body).not.toHaveProperty('encryptedCredentials');
    connectionId = connection.body.id;
    expect(typeof connectionId).toBe('string');

    const settingsPath =
      `/api/seller/marketplace-connections/${connectionId}/stock-check-settings`;

    await http.put(settingsPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .send({ isActive: true, intervalMinutes: 60 })
      .expect(403);

    await http.put(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ isActive: true, intervalMinutes: 29 })
      .expect(400);

    const enabled = await http.put(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ isActive: true, intervalMinutes: 60 })
      .expect(200);
    expect(enabled.body).toMatchObject({
      connectionId, isActive: true, intervalMinutes: 60, lastCheckedAt: null,
    });
    expect(Date.parse(enabled.body.nextCheckAt)).toBeGreaterThan(Date.now());
    expect(enabled.body).not.toHaveProperty('lockToken');

    const disabled = await http.put(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ isActive: false, intervalMinutes: 60 })
      .expect(200);
    expect(disabled.body).toMatchObject({ connectionId, isActive: false, nextCheckAt: null });


    const preview = await http.post(`${connectionsPath}/${connectionId}/products/42/preview`)
      .set('Authorization', `Bearer ${bearer}`)
      .send({
        sku, categoryPath: 'Nex E2E Pazaryeri', unitType: 'ADET',
        moq: 12, basePrice: 90, stockQuantity: 36,
        ...(isN11 ? {} : {
          variants: [{ barcode, sku: `${sku}-MAVI`, price: 95, stockQuantity: 36 }],
        }),
      })
      .expect(201);
    jobId = preview.body.id ?? preview.body.jobId ?? preview.body.job?.id;
    expect(typeof jobId).toBe('string');

    await http.post(`${jobsPath}/${jobId}/confirm`)
      .set('Authorization', `Bearer ${bearer}`)
      .expect(201);
    await http.post(`${jobsPath}/${jobId}/process-next`)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ batchSize: 1 })
      .expect(201);

    const job = await prisma!.productImportJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ status: 'COMPLETED', errorRows: 0, newRows: 1 });

    const product = await prisma!.product.findFirstOrThrow({
      where: { sellerId, sku },
      include: { variants: true },
    });
    expect(product).toMatchObject({ isApproved: false, moq: 12, stockQuantity: 36 });
    expect(Number(product.basePrice)).toBe(90);
    expect(product.variants).toHaveLength(isN11 ? 0 : 1);
    if (!isN11) {
      expect(product.variants[0].stockQuantity).toBe(36);
      expect(Number(product.variants[0].price)).toBe(95);
    }

    const detailPath = `/api/products/${product.id}`;
    const catalog = () => http.get('/api/products')
      .query({ sellerId })
      .set('Authorization', `Bearer ${buyerBearer}`)
      .expect(200);
    const sellerNotifications = () => http.get('/api/notifications/mine')
      .set('Authorization', `Bearer ${bearer}`)
      .expect(200);

    if (isN11) {
      const sellerProducts = await http.get('/api/products/mine')
        .set('Authorization', `Bearer ${bearer}`)
        .expect(200);
      expect(sellerProducts.body).toContainEqual(expect.objectContaining({
        id: product.id,
        n11StockPreviewAvailable: false,
      }));
      await http.get(`${connectionsPath}/stock-preview/${product.id}`)
        .set('Authorization', `Bearer ${bearer}`)
        .expect(404);
    }

    if (!isN11) {
      await http.get(`${connectionsPath}/stock-preview/${product.id}`)
        .set('Authorization', `Bearer ${bearer}`)
        .expect(404);
    }

    const pendingCatalog = await catalog();
    expect(pendingCatalog.body).not.toContainEqual(expect.objectContaining({ id: product.id }));
    await http.get(detailPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .expect(404);

    if (decision === 'ret') {
      await http.post(`/api/admin/products/${product.id}/reject-marketplace`)
        .set('Authorization', `Bearer ${adminBearer}`)
        .send({ reason: rejectionReason })
        .expect(201);

      await http.post(`/api/admin/products/${product.id}/approve`)
        .set('Authorization', `Bearer ${adminBearer}`)
        .expect(400);
      await http.patch(`${detailPath}/approve`)
        .set('Authorization', `Bearer ${adminBearer}`)
        .expect(400);

      const rejected = await prisma!.product.findUniqueOrThrow({ where: { id: product.id } });
      expect(rejected.isApproved).toBe(false);
      expect(rejected.marketplaceRejectedAt).toBeInstanceOf(Date);

      const sellerAfterRejection = await http.get('/api/products/mine')
        .set('Authorization', `Bearer ${bearer}`)
        .expect(200);
      expect(sellerAfterRejection.body).toContainEqual(expect.objectContaining({
        id: product.id,
        isApproved: false,
        marketplaceRejectedAt: rejected.marketplaceRejectedAt!.toISOString(),
        marketplaceRejectionReason: rejectionReason,
      }));


      const notifications = await prisma!.notification.findMany({
        where: {
          userId: sellerUserId,
          message: { contains: rejectionReason },
        },
      });
      expect(notifications).toHaveLength(1);
      expect(notifications[0].link).toBe('/seller/products/import');
      const inbox = await sellerNotifications();
      expect(inbox.body).toContainEqual(expect.objectContaining({ id: notifications[0].id }));
      const rejectedCatalog = await catalog();
      expect(rejectedCatalog.body).not.toContainEqual(expect.objectContaining({ id: product.id }));
      expect(await prisma!.notification.count({
        where: { userId: sellerUserId, message: approvalMessage },
      })).toBe(0);

      await http.get(detailPath)
        .set('Authorization', `Bearer ${buyerBearer}`)
        .expect(404);
      const correctedDescription = `Düzeltilmiş ürün açıklaması ${product.id}`;
      await http.patch(detailPath)
        .set('Authorization', `Bearer ${bearer}`)
        .send({ description: correctedDescription })
        .expect(200);

      const resubmitPath = `${detailPath}/marketplace-resubmit`;
      const otherSellerBearer = await tokenFor('nex-e2e-user-other-seller');
      await http.post(resubmitPath)
        .set('Authorization', `Bearer ${otherSellerBearer}`)
        .expect(404);
      await http.post(resubmitPath)
        .set('Authorization', `Bearer ${buyerBearer}`)
        .expect(403);

      const resubmitted = await http.post(resubmitPath)
        .set('Authorization', `Bearer ${bearer}`)
        .expect(201);
      expect(resubmitted.body).toMatchObject({ id: product.id, status: 'PENDING' });
      expect(typeof resubmitted.body.marketplaceResubmittedAt).toBe('string');

      await http.post(resubmitPath)
        .set('Authorization', `Bearer ${bearer}`)
        .expect(400);

      const pendingAdmin = await http.get('/api/admin/products')
        .set('Authorization', `Bearer ${adminBearer}`)
        .expect(200);
      expect(pendingAdmin.body).toContainEqual(expect.objectContaining({
        id: product.id,
        description: correctedDescription,
        isApproved: false,
        isActive: false,
        marketplaceRejectedAt: null,
        marketplacePreviousRejectedAt: rejected.marketplaceRejectedAt!.toISOString(),
        marketplacePreviousRejectionReason: rejectionReason,
        marketplaceResubmittedAt: resubmitted.body.marketplaceResubmittedAt,
      }));

      expect((await catalog()).body).not.toContainEqual(
        expect.objectContaining({ id: product.id }),
      );
      await http.get(detailPath)
        .set('Authorization', `Bearer ${buyerBearer}`)
        .expect(404);

      await http.post(`/api/admin/products/${product.id}/approve`)
        .set('Authorization', `Bearer ${adminBearer}`)
        .expect(201);

      expect((await catalog()).body).toContainEqual(expect.objectContaining({ id: product.id }));
      const visible = await http.get(detailPath)
        .set('Authorization', `Bearer ${buyerBearer}`)
        .expect(200);
      expect(visible.body).toMatchObject({ id: product.id, description: correctedDescription });
      expect(visible.body).not.toHaveProperty('marketplacePreviousRejectionReason');

      expect(await prisma!.notification.count({
        where: { userId: sellerUserId, message: approvalMessage },
      })).toBe(1);
      return;
    }

    await http.post(`/api/admin/products/${product.id}/approve`)
      .set('Authorization', `Bearer ${adminBearer}`)
      .expect(201);
    await http.patch(`${detailPath}/approve`)
      .set('Authorization', `Bearer ${adminBearer}`)
      .expect(200);

    const notifications = await prisma!.notification.findMany({
      where: { userId: sellerUserId, message: approvalMessage },
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      title: 'Ürününüz onaylandı',
      link: '/seller/products/import',
    });

    const detail = await http.get(detailPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .expect(200);
    expect(detail.body).toMatchObject({ id: product.id, moq: 12 });
    expect(Number(detail.body.basePrice)).toBe(90);

    const inbox = await sellerNotifications();
    expect(inbox.body).toContainEqual(expect.objectContaining({ id: notifications[0].id }));
    const approvedCatalog = await catalog();
    expect(approvedCatalog.body).toContainEqual(expect.objectContaining({ id: product.id, moq: 12 }));

    const scheduledStockChecks = app!.get(MarketplaceConnectionService);
    await http.put(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ isActive: true, intervalMinutes: 60 })
      .expect(200);

    await prisma!.marketplaceStockCheck.update({
      where: { connectionId },
      data: { nextCheckAt: new Date(Date.now() - 1000) },
    });

    const upstream = jest.mocked(globalThis.fetch);
    const requestCount = upstream.mock.calls.length;
    await Promise.all([
      scheduledStockChecks.runDueStockChecks(),
      scheduledStockChecks.runDueStockChecks(),
    ]);
    expect(upstream.mock.calls.length - requestCount).toBe(1);

    const scheduledResult = await prisma!.marketplaceStockCheck.findUniqueOrThrow({
      where: { connectionId },
    });
    expect(scheduledResult).toMatchObject({
      lastAttemptAt: expect.any(Date),
      lastCheckedAt: expect.any(Date),
      lastErrorCode: null,
      lockToken: null,
      lockExpiresAt: null,
      lastResult: {
        checkedProducts: 1,
        checkedItems: 1,
        differenceCount: 1,
        unavailableCount: 0,
        differences: [expect.objectContaining({
          productId: product.id,
          currentStock: 36,
          sourceStock: 999,
          reservedQuantity: 0,
          difference: 963,
        })],
      },
    });
    expect(scheduledResult.nextCheckAt!.getTime()).toBeGreaterThan(Date.now());

    const buyerAfterCheck = await http.get(detailPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .expect(200);
    const beforeStock = isN11 ? detail.body.availableStock : detail.body.variants[0].availableStock;
    const afterStock = isN11
      ? buyerAfterCheck.body.availableStock
      : buyerAfterCheck.body.variants[0].availableStock;
    expect(beforeStock).toBe(36);
    expect(afterStock).toBe(beforeStock);
    expect(buyerAfterCheck.body).not.toHaveProperty('lastResult');

    const engagementPath = `${detailPath}/engagement`;
    await http.post(engagementPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ kind: 'VIEW' })
      .expect(403);

    const buyerEngagement = (kind: string) => http.post(engagementPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .send({ kind });
    await buyerEngagement('INVALID').expect(400);
    await buyerEngagement('VIEW').expect(201);
    await buyerEngagement('VIEW').expect(201);
    await buyerEngagement('ADD_TO_CART').expect(201);

    const engagementRows = await prisma!.productEngagement.findMany({
      where: { productId: product.id },
      select: { buyerId: true, kind: true },
    });
    expect(engagementRows).toHaveLength(2);
    expect(engagementRows.map(({ kind }) => kind).sort())
      .toEqual(['ADD_TO_CART', 'VIEW']);
    expect(new Set(engagementRows.map(({ buyerId }) => buyerId)).size).toBe(1);

    const differencePreviewPath = `/api/seller/marketplace-connections/${connectionId}/stock-check-preview`;
    const checkedAt = scheduledResult.lastCheckedAt!.toISOString();
    const selection = { checkedAt, rowIndexes: [0] };
    const otherSellerStockBearer = await tokenFor('nex-e2e-user-other-seller');

    await http.post(differencePreviewPath)
      .set('Authorization', `Bearer ${otherSellerStockBearer}`)
      .send(selection)
      .expect(404);
    await http.post(differencePreviewPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .send(selection)
      .expect(403);
    await http.post(differencePreviewPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ ...selection, checkedAt: new Date(0).toISOString() })
      .expect(400);

    const setTestStock = async (stockQuantity: number) => {
      if (isN11) {
        await prisma!.product.update({
          where: { id: product.id }, data: { stockQuantity },
        });
      } else {
        await prisma!.productVariant.update({
          where: { id: product.variants[0].id }, data: { stockQuantity },
        });
      }
    };
    const readBuyerStock = async () => {
      const response = await http.get(detailPath)
        .set('Authorization', `Bearer ${buyerBearer}`)
        .expect(200);
      return isN11 ? response.body.availableStock : response.body.variants[0].availableStock;
    };

    await setTestStock(35);
    await http.post(differencePreviewPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send(selection)
      .expect(400);
    await setTestStock(36);

    const differencePreview = await http.post(differencePreviewPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send(selection)
      .expect(201);
    const differenceJobId: string = differencePreview.body.id;
    expect(typeof differenceJobId).toBe('string');
    stockPriceJobIds.push(differenceJobId);
    expect(differencePreview.body).toMatchObject({ status: 'READY', updateRows: 1, errorRows: 0 });
    expect(await readBuyerStock()).toBe(36);

    await http.post(`${jobsPath}/${differenceJobId}/confirm`)
      .set('Authorization', `Bearer ${bearer}`)
      .expect(201);
    await http.post(`${jobsPath}/${differenceJobId}/process-next`)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ batchSize: 1 })
      .expect(201);
    expect(await readBuyerStock()).toBe(999);

    // Sonraki test adımları başlangıç stoğunu kullanır.
    await setTestStock(36);

    await http.put(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ isActive: false, intervalMinutes: 60 })
      .expect(200);
    const adminStockChecksPath = '/api/admin/marketplace-stock-checks';
    const sellerResult = await http.get(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .expect(200);
    expect(sellerResult.body).toMatchObject({
      connectionId,
      isActive: false,
      lastErrorCode: null,
      lastResult: scheduledResult.lastResult,
    });
    expect(sellerResult.body).not.toHaveProperty('lockToken');

    await http.get(settingsPath)
      .set('Authorization', `Bearer ${buyerBearer}`)
      .expect(403);
    for (const token of [bearer, buyerBearer]) {
      await http.get(adminStockChecksPath)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    }

    const adminResult = await http.get(adminStockChecksPath)
      .set('Authorization', `Bearer ${adminBearer}`)
      .expect(200);
    const adminRow = adminResult.body.items.find((item: { connectionId: string }) =>
      item.connectionId === connectionId,
    );
    expect(adminRow).toMatchObject({
      connectionId,
      isActive: false,
      lastErrorCode: null,
      connection: { provider: isN11 ? 'N11' : 'TRENDYOL' },
    });
    expect(adminRow).not.toHaveProperty('lastResult');
    expect(adminRow).not.toHaveProperty('lockToken');
    expect(adminRow.connection).not.toHaveProperty('encryptedCredentials');

    await prisma!.marketplaceStockCheck.update({
      where: { connectionId },
      data: { isActive: true, nextCheckAt: new Date(Date.now() - 1000) },
    });
    upstream.mockRejectedValueOnce(new Error('Sahte pazaryeri bağlantı hatası'));
    await scheduledStockChecks.runDueStockChecks();

    const failedResult = await http.get(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .expect(200);
    expect(failedResult.body).toMatchObject({
      lastErrorCode: 'HTTP_502',
      lastCheckedAt: scheduledResult.lastCheckedAt!.toISOString(),
      lastResult: scheduledResult.lastResult,
    });
    const adminAfterFailure = await http.get(adminStockChecksPath)
      .set('Authorization', `Bearer ${adminBearer}`)
      .expect(200);
    expect(adminAfterFailure.body.items).toContainEqual(expect.objectContaining({
      connectionId,
      lastErrorCode: 'HTTP_502',
    }));

    await http.put(settingsPath)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ isActive: false, intervalMinutes: 60 })
      .expect(200);

    const disabledRequestCount = upstream.mock.calls.length;
    await scheduledStockChecks.runDueStockChecks();
    expect(upstream.mock.calls.length).toBe(disabledRequestCount);

    if (isN11) {
      const sellerProducts = await http.get('/api/products/mine')
        .set('Authorization', `Bearer ${bearer}`)
        .expect(200);
      expect(sellerProducts.body).toContainEqual(expect.objectContaining({
        id: product.id,
        n11StockPreviewAvailable: true,
      }));

      const stockPreview = await http.get(`${connectionsPath}/stock-preview/${product.id}`)
        .set('Authorization', `Bearer ${bearer}`)
        .expect(200);
      expect(stockPreview.body).toEqual({
        productId: product.id,
        currentStock: 36,
        sourceStock: 999,
        reservedQuantity: 0,
        difference: 963,
        belowReservation: false,
      });
      expect(await prisma!.product.findUniqueOrThrow({ where: { id: product.id } }))
        .toMatchObject({ stockQuantity: 36, reservedQuantity: 0 });

      const updateStock = (expectedReservedQuantity: number, newTotalStock: number) =>
        http.patch(`${connectionsPath}/stock/${product.id}`)
          .set('Authorization', `Bearer ${bearer}`)
          .send({ expectedStock: 36, expectedReservedQuantity, newTotalStock });

      await prisma!.product.update({
        where: { id: product.id },
        data: { reservedQuantity: 8 },
      });

      await updateStock(0, 20).expect(409);
      await updateStock(8, 7).expect(400);
      expect(await prisma!.product.findUniqueOrThrow({ where: { id: product.id } }))
        .toMatchObject({ stockQuantity: 36, reservedQuantity: 8 });

      const updatedStock = await updateStock(8, 20).expect(200);
      expect(updatedStock.body).toEqual({
        productId: product.id,
        stockQuantity: 20,
        reservedQuantity: 8,
        availableStock: 12,
      });

      await updateStock(8, 21).expect(409);
      const finalProduct = await prisma!.product.findUniqueOrThrow({ where: { id: product.id } });
      expect(finalProduct).toMatchObject({ stockQuantity: 20, reservedQuantity: 8 });
      expect(Number(finalProduct.basePrice)).toBe(90);

      const previewStockPrice = async (edit: { price?: string; stockQuantity?: number }) => {
        const result = await http.post('/api/products/bulk-import/stock-price/preview')
          .set('Authorization', `Bearer ${bearer}`)
          .send({ rows: [{ productId: product.id, ...edit }] });
        if (result.status !== 201) {
          throw new Error(`Stok/fiyat önizlemesi HTTP ${result.status}: ${JSON.stringify(result.body?.message)}`);
        }
        expect(typeof result.body.id).toBe('string');
        stockPriceJobIds.push(result.body.id);
        expect(result.body).toMatchObject({ updateRows: 1, errorRows: 0 });
        return result.body.id as string;
      };

      const applyStockPrice = async (id: string) => {
        await http.post(`${jobsPath}/${id}/confirm`)
          .set('Authorization', `Bearer ${bearer}`)
          .expect(201);
        await http.post(`${jobsPath}/${id}/process-next`)
          .set('Authorization', `Bearer ${bearer}`)
          .send({ batchSize: 1 })
          .expect(201);
        return prisma!.productImportRow.findFirstOrThrow({ where: { jobId: id } });
      };

      const readProduct = () =>
        prisma!.product.findUniqueOrThrow({ where: { id: product.id } });

      const priceOnly = await previewStockPrice({ price: '101.25' });
      expect(Number((await readProduct()).basePrice)).toBe(90);
      expect((await applyStockPrice(priceOnly)).action).toBe('UPDATE');
      const afterPrice = await readProduct();
      expect(afterPrice).toMatchObject({ stockQuantity: 20, reservedQuantity: 8 });
      expect(Number(afterPrice.basePrice)).toBe(101.25);

      const stockOnly = await previewStockPrice({ stockQuantity: 28 });
      expect((await applyStockPrice(stockOnly)).action).toBe('UPDATE');
      const afterStock = await readProduct();
      expect(afterStock).toMatchObject({ stockQuantity: 28, reservedQuantity: 8 });
      expect(Number(afterStock.basePrice)).toBe(101.25);

      const buyerAfterStockPrice = await http.get(detailPath)
        .set('Authorization', `Bearer ${buyerBearer}`)
        .expect(200);
      expect(Number(buyerAfterStockPrice.body.basePrice)).toBe(101.25);
      expect(buyerAfterStockPrice.body.availableStock).toBe(20);
      expect(buyerAfterStockPrice.body).not.toHaveProperty('reservedQuantity');
      expect(buyerAfterStockPrice.body).not.toHaveProperty('normalized');


      const stalePrice = await previewStockPrice({ price: '105.00' });
      await prisma!.product.update({
        where: { id: product.id },
        data: { basePrice: 102 },
      });
      const priceError = await applyStockPrice(stalePrice);
      expect(priceError.action).toBe('ERROR');
      expect(priceError.errors).toEqual([expect.stringContaining('önizlemeden sonra değişti')]);
      expect(Number((await readProduct()).basePrice)).toBe(102);

      const staleReservation = await previewStockPrice({ stockQuantity: 25 });
      await prisma!.product.update({
        where: { id: product.id },
        data: { reservedQuantity: 9 },
      });
      const reservationError = await applyStockPrice(staleReservation);
      expect(reservationError.action).toBe('ERROR');
      expect(reservationError.errors).toEqual([expect.stringContaining('önizlemeden sonra değişti')]);
      expect(await readProduct()).toMatchObject({ stockQuantity: 28, reservedQuantity: 9 });

      const adminJobsPath = '/api/admin/stock-price-jobs';
      for (const token of [bearer, buyerBearer]) {
        await http.get(adminJobsPath)
          .set('Authorization', `Bearer ${token}`)
          .expect(403);
      }

      const history = await http.get(adminJobsPath)
        .set('Authorization', `Bearer ${adminBearer}`)
        .expect(200);
      expect(history.body.items).toContainEqual(expect.objectContaining({
        id: priceOnly,
        updateRows: 1,
        errorRows: 0,
        seller: expect.objectContaining({ id: sellerId }),
      }));
      expect(history.body.items).toContainEqual(expect.objectContaining({
        id: staleReservation,
        errorRows: 1,
        rows: [expect.objectContaining({
          rowNumber: 1,
          errors: [expect.stringContaining('önizlemeden sonra değişti')],
        })],
      }));
      expect(history.body.items).not.toContainEqual(expect.objectContaining({ id: jobId }));

      return;
    }

    const variantId = product.variants[0].id;
    const sellerProducts = await http.get('/api/products/mine')
      .set('Authorization', `Bearer ${bearer}`)
      .expect(200);
    expect(sellerProducts.body).toContainEqual(expect.objectContaining({
      id: product.id,
      trendyolStockPreviewAvailable: true,
      n11StockPreviewAvailable: false,
    }));

    const stockPreview = await http.get(`${connectionsPath}/stock-preview/${product.id}`)
      .set('Authorization', `Bearer ${bearer}`)
      .expect(200);
    expect(stockPreview.body).toEqual({
      productId: product.id,
      variants: [{
        variantId: variantId,
        name: product.variants[0].name,
        barcode,
        matched: true,
        currentStock: 36,
        sourceStock: 999,
        reservedQuantity: 0,
        difference: 963,
        belowReservation: false,
      }],
    });
    expect(await prisma!.productVariant.findUniqueOrThrow({ where: { id: variantId } }))
      .toMatchObject({ stockQuantity: 36, reservedQuantity: 0 });


    const updateVariantStock = (
      targetVariantId: string,
      expectedBarcode: string,
      expectedReservedQuantity: number,
      newTotalStock: number,
    ) => http.patch(`${connectionsPath}/stock/${product.id}/variants/${targetVariantId}`)
      .set('Authorization', `Bearer ${bearer}`)
      .send({ expectedBarcode, expectedStock: 36, expectedReservedQuantity, newTotalStock });

    await updateVariantStock('missing-variant', barcode, 0, 20).expect(404);
    await updateVariantStock(variantId, 'stale-barcode', 0, 20).expect(409);

    await prisma!.productVariant.update({
      where: { id: variantId },
      data: { reservedQuantity: 8 },
    });
    await updateVariantStock(variantId, barcode, 0, 20).expect(409);
    await updateVariantStock(variantId, barcode, 8, 7).expect(400);
    expect(await prisma!.productVariant.findUniqueOrThrow({ where: { id: variantId } }))
      .toMatchObject({ stockQuantity: 36, reservedQuantity: 8 });

    const updatedVariantStock = await updateVariantStock(variantId, barcode, 8, 20).expect(200);
    expect(updatedVariantStock.body).toEqual({
      productId: product.id,
      variantId,
      stockQuantity: 20,
      reservedQuantity: 8,
      availableStock: 12,
    });

    await updateVariantStock(variantId, barcode, 8, 21).expect(409);
    const savedVariant = await prisma!.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    expect(savedVariant).toMatchObject({ stockQuantity: 20, reservedQuantity: 8 });
    expect(Number(savedVariant.price)).toBe(95);
    expect(await prisma!.product.findUniqueOrThrow({ where: { id: product.id } }))
      .toMatchObject({ stockQuantity: 36, reservedQuantity: 0 });

    await prisma!.productVariant.update({
      where: { id: variantId },
      data: { stockQuantity: 36, reservedQuantity: 0 },
    });

    const createOrder = (quantity: number, expectedTotalAmount: string) =>
      http.post('/api/orders/direct')
        .set('Authorization', `Bearer ${buyerBearer}`)
        .send({ productId: product.id, variantId, quantity, expectedTotalAmount });

    await createOrder(13, '1235.00').expect(400);
    await createOrder(24, '2160.00').expect(400);
    expect(await prisma!.order.count({ where: { productId: product.id } })).toBe(0);
    expect(await prisma!.productVariant.findUniqueOrThrow({ where: { id: variantId } }))
      .toMatchObject({ stockQuantity: 36, reservedQuantity: 0 });

    const response = await createOrder(24, '2280.00').expect(201);
    expect(response.body.order).toMatchObject({
      productId: product.id,
      variantId,
      quantity: 24,
      status: 'PENDING_PAYMENT',
      stockReservationStatus: 'RESERVED',
    });
    expect(Number(response.body.order.unitPriceSnapshot)).toBe(95);
    expect(Number(response.body.order.totalAmount)).toBe(2280);
    expect(await prisma!.productVariant.findUniqueOrThrow({ where: { id: variantId } }))
      .toMatchObject({ stockQuantity: 36, reservedQuantity: 24 });
    expect(await prisma!.product.findUniqueOrThrow({ where: { id: product.id } }))
      .toMatchObject({ reservedQuantity: 0 });
  });
});
