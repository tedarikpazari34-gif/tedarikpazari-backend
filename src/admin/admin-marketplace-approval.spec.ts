import { AdminService } from './admin.service';

describe('Admin marketplace product approval notification', () => {
  const product = {
    id: 'product-42',
    sellerId: 'seller-company',
    title: 'Örnek ürün',
    archivedAt: null,
    isApproved: false,
  };
  const approved = { ...product, isApproved: true };
  const updateMany = jest.fn();
  const findFirst = jest.fn();
  const findUsers = jest.fn();
  const createNotifications = jest.fn();
  const tx = {
    product: { updateMany, findFirst },
    user: { findMany: findUsers },
    notification: { createMany: createNotifications },
  };
  const transaction = jest.fn();
  const findProduct = jest.fn();
  const findImportRows = jest.fn();
  const service: AdminService = Object.assign(Object.create(AdminService.prototype), {
    prisma: {
      product: { findUnique: findProduct },
      productImportRow: { findMany: findImportRows },
      $transaction: transaction,
    },
  });

  beforeEach(() => {
    jest.resetAllMocks();
    findProduct.mockResolvedValue(product);
    findImportRows.mockResolvedValue([{
      productId: product.id,
      job: { sellerId: product.sellerId },
      rawData: { marketplaceOrigin: { provider: 'TRENDYOL' } },
    }]);
    transaction.mockImplementation((work: (client: typeof tx) => Promise<unknown>) => work(tx));
    findFirst.mockResolvedValue(approved);
    findUsers.mockResolvedValue([{ id: 'seller-user' }]);
  });

  it('records an approval notification for the product seller company', async () => {
    updateMany.mockResolvedValue({ count: 1 });

    await expect(service.approveProduct(product.id)).resolves.toEqual(approved);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: product.id, archivedAt: null, isApproved: false, marketplaceRejectedAt: null },
      data: { isApproved: true },
    });
    expect(findUsers).toHaveBeenCalledWith({
      where: { companyId: product.sellerId, role: 'SELLER' },
      select: { id: true },
    });
    expect(createNotifications).toHaveBeenCalledWith({
      data: [{
        userId: 'seller-user',
        type: 'SYSTEM',
        title: 'Ürününüz onaylandı',
        message: 'Örnek ürün yönetici tarafından onaylandı.',
        link: '/seller/products/import',
      }],
    });
  });

  it('does not record another notification when the approval changes no row', async () => {
    updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    await service.approveProduct(product.id);
    await service.approveProduct(product.id);

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(findUsers).toHaveBeenCalledTimes(1);
    expect(createNotifications).toHaveBeenCalledTimes(1);
  });

  it('records the rejection reason and notifies the seller when a pending product is rejected', async () => {
    updateMany.mockResolvedValue({ count: 1 });
    const reason = 'Kategori seçimini düzeltin.';

    await expect(service.rejectMarketplaceProduct(product.id, `  ${reason}  `))
      .resolves.toEqual({ id: product.id, status: 'REJECTED', rejectionReason: reason });

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: product.id, archivedAt: null, isApproved: false, marketplaceRejectedAt: null },
      data: {
        marketplaceRejectedAt: expect.any(Date),
        marketplaceRejectionReason: reason,
        isActive: false,
      },
    });
    expect(findUsers).toHaveBeenCalledWith({
      where: { companyId: product.sellerId, role: 'SELLER' },
      select: { id: true },
    });
    expect(createNotifications).toHaveBeenCalledWith({
      data: [{
        userId: 'seller-user',
        type: 'SYSTEM',
        title: 'Ürününüz reddedildi',
        message: `Örnek ürün: ${reason}`,
        link: '/seller/products/import',
      }],
    });
  });

  it('does not issue a rejection notification if approval already won the decision', async () => {
    findProduct.mockResolvedValue(approved);
    updateMany.mockResolvedValue({ count: 0 });

    await expect(service.rejectMarketplaceProduct(product.id, 'Kategori bilgisi eksik'))
      .rejects.toThrow('Bu ürün için artık ret kararı verilemez');
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it('does not approve a rejected product if rejection won during the approval attempt', async () => {
    updateMany.mockResolvedValue({ count: 0 });
    findFirst.mockResolvedValue({
      ...product, isActive: false, marketplaceRejectedAt: new Date(0),
    });

    await expect(service.approveProduct(product.id))
      .rejects.toThrow('Reddedilmiş pazaryeri ürünü onaylanamaz');
    expect(createNotifications).not.toHaveBeenCalled();
  });
});
