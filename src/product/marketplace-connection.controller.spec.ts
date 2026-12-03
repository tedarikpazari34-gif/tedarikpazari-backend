import {
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { MarketplaceProvider, Role } from '@prisma/client';
import request = require('supertest');
import { SensitiveDataService } from '../common/security/sensitive-data.service';
import { PrismaService } from '../prisma.service';
import { MarketplaceConnectionController } from './marketplace-connection.controller';
import { MarketplaceConnectionService } from './marketplace-connection.service';
import { ProductImportService } from './product-import.service';

describe('Trendyol marketplace connection HTTP', () => {
  let app: INestApplication;
  const route = '/seller/marketplace-connections/trendyol';
  const input = {
    externalStoreId: '12345',
    apiKey: 'fake-test-api-key',
    apiSecret: 'fake-test-api-secret',
  };
  const create = jest.fn();
  const findFirst = jest.fn();
  const createMarketplacePreview = jest.fn();
  const encrypt = jest.fn();
  const assertImportAccess = jest.fn();

  beforeAll(async () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, MarketplaceConnectionController);
    expect(guards.map((guard: { name: string }) => guard.name)).toEqual([
      'JwtAuthGuard',
      'CompanyStatusGuard',
    ]);

    const moduleRef = await Test.createTestingModule({
      controllers: [MarketplaceConnectionController],
      providers: [
        MarketplaceConnectionService,
        { provide: PrismaService, useValue: { marketplaceConnection: { create, findFirst } } },
        {
          provide: SensitiveDataService,
          useValue: {
            encrypt,
            isEncrypted: () => true,
            decrypt: () => JSON.stringify({ apiKey: 'fake-key', apiSecret: 'fake-secret' }),
          },
        },
        { provide: ProductImportService, useValue: { assertImportAccess, createMarketplacePreview } },
      ],
    })
      .overrideGuard(guards[0])
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest();
          const token = req.headers.authorization;
          if (token !== 'Bearer seller-test' && token !== 'Bearer buyer-test') {
            throw new UnauthorizedException();
          }
          req.user = {
            role: token === 'Bearer seller-test' ? Role.SELLER : Role.BUYER,
            companyId: 'company-test',
          };
          return true;
        },
      })
      .overrideGuard(guards[1])
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    assertImportAccess.mockImplementation(async (user: { role: Role }) => {
      if (user.role !== Role.SELLER) throw new ForbiddenException();
    });
    encrypt.mockReturnValue('encrypted-test-payload');
    create.mockImplementation(async ({ data, select }) => {
      const fields = { ...data, id: 'connection-test', createdAt: new Date(0) };
      return Object.fromEntries(Object.keys(select).map((key) => [key, fields[key]]));
    });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('rejects a request without a session', async () => {
    await request(app.getHttpServer()).post(route).send(input).expect(401);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a signed-in buyer', async () => {
    await request(app.getHttpServer()).post(route)
      .set('Authorization', 'Bearer buyer-test').send(input).expect(403);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects invalid input and extra fields without echoing credentials', async () => {
    const response = await request(app.getHttpServer()).post(route)
      .set('Authorization', 'Bearer seller-test')
      .send({ ...input, externalStoreId: 'invalid', sellerId: 'other-company' })
      .expect(400);

    expect(response.text).not.toContain(input.apiSecret);
    expect(create).not.toHaveBeenCalled();
  });

  it('creates a disabled connection and returns only public fields', async () => {
    const response = await request(app.getHttpServer()).post(route)
      .set('Authorization', 'Bearer seller-test').send(input).expect(201);

    expect(response.body).toEqual({
      id: 'connection-test',
      provider: MarketplaceProvider.TRENDYOL,
      externalStoreId: input.externalStoreId,
      isEnabled: false,
      createdAt: new Date(0).toISOString(),
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        sellerId: 'company-test',
        encryptedCredentials: 'encrypted-test-payload',
      }),
    }));
  });

  const previewRoute = `${route}/connection-test/products/42/preview`;
  const previewInput = {
    sku: 'NEX-42',
    categoryPath: 'Ev > Tekstil',
    unitType: 'adet',
    moq: 10,
    basePrice: 90,
    stockQuantity: 20,
    variants: [{ barcode: '0001', sku: 'NEX-42-MAVI', price: 95, stockQuantity: 0 }],
  };

  it('rejects extra fields in a selected variant before looking up the store', async () => {
    await request(app.getHttpServer()).post(previewRoute)
      .set('Authorization', 'Bearer seller-test')
      .send({
        ...previewInput,
        variants: [{ ...previewInput.variants[0], productId: 'existing-product' }],
      })
      .expect(400);

    expect(findFirst).not.toHaveBeenCalled();
    expect(createMarketplacePreview).not.toHaveBeenCalled();
  });

  it('returns the shared preview result and uses the seller-entered prices and stocks', async () => {
    findFirst.mockResolvedValue({
      externalStoreId: '12345',
      encryptedCredentials: 'encrypted-test-payload',
    });
    createMarketplacePreview.mockResolvedValue({ id: 'preview-test' });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({
        content: [{
          contentId: 42,
          title: 'Trendyol ürün adı',
          variants: [{
            barcode: '0001',
            stock: { quantity: 999 },
            price: { salePrice: 450 },
          }],
        }],
      })),
    );

    try {
      const response = await request(app.getHttpServer()).post(previewRoute)
        .set('Authorization', 'Bearer seller-test').send(previewInput).expect(201);

      expect(response.body).toEqual({ id: 'preview-test' });
      expect(create).not.toHaveBeenCalled();
      expect(createMarketplacePreview).toHaveBeenCalledWith(
        { role: Role.SELLER, companyId: 'company-test' },
        expect.objectContaining({
          sku: 'NEX-42',
          basePrice: 90,
          stockQuantity: 20,
          relatedRows: { variants: [expect.objectContaining({
            raw: expect.objectContaining({ barcode: '0001', price: 95, stockQuantity: 0 }),
          })] },
        }),
      );
    } finally {
      fetchMock.mockRestore();
    }
  });
});
