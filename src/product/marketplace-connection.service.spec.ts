import {
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { MarketplaceProvider, Prisma, Role } from '@prisma/client';
import { SensitiveDataService } from '../common/security/sensitive-data.service';
import { PrismaService } from '../prisma.service';
import { MarketplaceConnectionService } from './marketplace-connection.service';
import { ProductImportService } from './product-import.service';

describe('MarketplaceConnectionService', () => {
  const seller = { role: Role.SELLER, companyId: 'seller-test' };
  const input = {
    externalStoreId: '12345',
    apiKey: 'fake-test-api-key',
    apiSecret: 'fake-test-api-secret',
  };

  const create = jest.fn();
  const assertImportAccess = jest.fn();
  const encrypt = jest.fn();
  const isEncrypted = jest.fn();
  const service = new MarketplaceConnectionService(
    { marketplaceConnection: { create } } as unknown as PrismaService,
    { encrypt, isEncrypted } as unknown as SensitiveDataService,
    { assertImportAccess } as unknown as ProductImportService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    assertImportAccess.mockResolvedValue(undefined);
    encrypt.mockReturnValue('encrypted-test-payload');
    isEncrypted.mockReturnValue(true);
  });

  it('stops before encryption and persistence when seller access is denied', async () => {
    assertImportAccess.mockRejectedValue(new ForbiddenException());

    await expect(service.createTrendyolConnection(seller, input))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(encrypt).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('never saves credentials when encryption fails', async () => {
    encrypt.mockImplementation(() => {
      throw new InternalServerErrorException();
    });

    await expect(service.createTrendyolConnection(seller, input))
      .rejects.toBeInstanceOf(InternalServerErrorException);
    expect(create).not.toHaveBeenCalled();
  });

  it('returns a conflict when the store already exists', async () => {
    create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError(
      'Duplicate connection',
      { code: 'P2002', clientVersion: 'test' },
    ));

    await expect(service.createTrendyolConnection(seller, input))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('persists encrypted credentials and selects only public connection fields', async () => {
    const stored = {
      id: 'connection-test',
      provider: MarketplaceProvider.TRENDYOL,
      externalStoreId: input.externalStoreId,
      isEnabled: false,
      createdAt: new Date('2026-12-03T00:00:00Z'),
      encryptedCredentials: 'encrypted-test-payload',
      sellerId: seller.companyId,
    };
    create.mockImplementation(async ({ select }) =>
      Object.fromEntries(
        Object.keys(select).map((key) => [key, stored[key as keyof typeof stored]]),
      ),
    );

    const result = await service.createTrendyolConnection(seller, input);

    expect(assertImportAccess).toHaveBeenCalledWith(seller);
    expect(encrypt).toHaveBeenCalledWith(JSON.stringify({
      apiKey: input.apiKey,
      apiSecret: input.apiSecret,
    }));
    expect(create).toHaveBeenCalledWith({
      data: {
        sellerId: seller.companyId,
        provider: MarketplaceProvider.TRENDYOL,
        externalStoreId: input.externalStoreId,
        encryptedCredentials: 'encrypted-test-payload',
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
    expect(result).toEqual({
      id: stored.id,
      provider: stored.provider,
      externalStoreId: stored.externalStoreId,
      isEnabled: false,
      createdAt: stored.createdAt,
    });
  });
});
