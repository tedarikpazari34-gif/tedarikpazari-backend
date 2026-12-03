import { ProductImportRowAction, ProductImportSource } from '@prisma/client';
import { ProductImportService } from './product-import.service';

describe('Marketplace import preview SKU policy', () => {
  const sellerId = 'seller-test';
  const sku = 'SKU-101';
  const current = { id: 'existing-product', sku, categoryId: null, archivedAt: null };
  const findMany = jest.fn();
  const productMatchesNormalized = jest.fn();

  const service: ProductImportService = Object.assign(
    Object.create(ProductImportService.prototype),
    { prisma: { product: { findMany } }, productMatchesNormalized },
  );

  const raw = {
    sku,
    title: 'Nex ürün adı',
    unitType: 'adet',
    moq: 10,
    quantityStep: 10,
    basePrice: 90,
  };
  const { normalized, errors } = service['normalizeImportedRow'](raw, new Map());
  const rows = [{ rowNumber: 1, raw, normalized, errors }];

  beforeEach(() => {
    jest.resetAllMocks();
    findMany.mockResolvedValue([current]);
    productMatchesNormalized.mockReturnValue(false);
  });

  it('returns a preview error when an API row matches an existing seller SKU', async () => {
    const [row] = await service['classifyRows'](
      ProductImportSource.API, sellerId, rows, new Map(),
    );

    expect(row.action).toBe(ProductImportRowAction.ERROR);
    expect(row.errors).toEqual([
      'Pazaryeri aktarımında mevcut ürün güncellenemez. Yeni bir Nex SKU girin',
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { sellerId, OR: [{ sku: { in: [sku] } }] },
    }));
    expect(productMatchesNormalized).not.toHaveBeenCalled();
  });

  it.each([ProductImportSource.EXCEL, ProductImportSource.XML])(
    'still classifies an existing SKU as an update for %s',
    async (source) => {
      const [row] = await service['classifyRows'](source, sellerId, rows, new Map());
      expect(row.action).toBe(ProductImportRowAction.UPDATE);
      expect(row.productId).toBe(current.id);
    },
  );

  it('classifies an unused API SKU as a new product', async () => {
    findMany.mockResolvedValue([]);

    const [row] = await service['classifyRows'](
      ProductImportSource.API, sellerId, rows, new Map(),
    );

    expect(row.action).toBe(ProductImportRowAction.NEW);
    expect(row.productId).toBeNull();
  });
});
