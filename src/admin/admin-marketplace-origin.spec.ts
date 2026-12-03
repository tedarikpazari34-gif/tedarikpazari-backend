import { AdminService } from './admin.service';

describe('Admin product marketplace origin', () => {
  const product = { id: 'product-42', sellerId: 'seller-1', title: 'Örnek ürün' };
  const findProducts = jest.fn();
  const findImportRows = jest.fn();
  const service: AdminService = Object.assign(Object.create(AdminService.prototype), {
    prisma: {
      product: { findMany: findProducts },
      productImportRow: { findMany: findImportRows },
    },
  });

  beforeEach(() => {
    jest.resetAllMocks();
    findProducts.mockResolvedValue([product]);
  });

  it('returns the provider without the raw import data or store connection ID', async () => {
    findImportRows.mockResolvedValue([{
      productId: product.id,
      job: { sellerId: product.sellerId },
      rawData: {
        marketplaceOrigin: {
          provider: 'TRENDYOL',
          connectionId: 'private-connection-id',
          externalProductId: 'external-product-id',
        },
      },
    }]);

    await expect(service.listAllProducts()).resolves.toEqual([
      { ...product, marketplaceProvider: 'TRENDYOL' },
    ]);
    expect(findImportRows).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        productId: { in: [product.id] },
        action: 'NEW',
        processedAt: { not: null },
        job: { source: 'API' },
      },
    }));
  });

  it('ignores a matching product ID if the import belongs to another seller', async () => {
    findImportRows.mockResolvedValue([{
      productId: product.id,
      job: { sellerId: 'other-seller' },
      rawData: { marketplaceOrigin: { provider: 'TRENDYOL' } },
    }]);

    await expect(service.listPendingProducts()).resolves.toEqual([
      { ...product, marketplaceProvider: null },
    ]);
  });
});
