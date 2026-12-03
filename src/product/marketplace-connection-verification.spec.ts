import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MarketplaceProvider, Role } from '@prisma/client';
import { SensitiveDataService } from '../common/security/sensitive-data.service';
import { PrismaService } from '../prisma.service';
import { MarketplaceConnectionService } from './marketplace-connection.service';
import { ProductImportService } from './product-import.service';

describe('Trendyol marketplace connection verification', () => {
  const seller = { role: Role.SELLER, companyId: 'seller-test' };
  const findFirst = jest.fn();
  const isEncrypted = jest.fn();
  const decrypt = jest.fn();
  const assertImportAccess = jest.fn();
  const createMarketplacePreview = jest.fn();
  const service = new MarketplaceConnectionService(
    { marketplaceConnection: { findFirst } } as unknown as PrismaService,
    { isEncrypted, decrypt } as unknown as SensitiveDataService,
    { assertImportAccess, createMarketplacePreview } as unknown as ProductImportService,
  );
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    jest.resetAllMocks();
    findFirst.mockResolvedValue({
      externalStoreId: '12345',
      encryptedCredentials: 'encrypted-test-payload',
    });
    isEncrypted.mockReturnValue(true);
    decrypt.mockReturnValue(JSON.stringify({ apiKey: 'fake-key', apiSecret: 'fake-secret' }));
    fetchMock = jest.spyOn(globalThis, 'fetch').mockRejectedValue(
      new Error('No live requests in this test'),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the lookup within the seller company and stops when no record matches', async () => {
    findFirst.mockResolvedValue(null);

    await expect(service.verifyTrendyolConnection(seller, 'other-company-connection'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(assertImportAccess).toHaveBeenCalledWith(seller);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: 'other-company-connection',
        sellerId: seller.companyId,
        provider: MarketplaceProvider.TRENDYOL,
      },
    }));
    expect(decrypt).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifies an empty product list using the approved-products GET endpoint', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ content: [] })));

    await expect(service.verifyTrendyolConnection(seller, 'connection-test'))
      .resolves.toEqual({ verified: true });

    const [url, options] = fetchMock.mock.calls[0];
    expect(url.href).toBe(
      'https://apigw.trendyol.com/integration/product/sellers/12345/products/approved?page=0&size=1',
    );
    expect(options).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: {
        Authorization: 'Basic ' + Buffer.from('fake-key:fake-secret').toString('base64'),
        'User-Agent': '12345 - NexTedarikPazari',
      },
    });
  });

  it.each([
    [401, BadRequestException],
    [403, BadRequestException],
    [429, ServiceUnavailableException],
    [500, BadGatewayException],
  ])('maps upstream HTTP %i without exposing its response body', async (status, errorClass) => {
    fetchMock.mockResolvedValue(new Response('private-upstream-detail', { status }));

    const result = service.verifyTrendyolConnection(seller, 'connection-test');
    await expect(result).rejects.toBeInstanceOf(errorClass);
    await expect(result).rejects.not.toThrow('private-upstream-detail');
  });

  it('rejects a malformed product list', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ content: 'invalid' })));

    await expect(service.verifyTrendyolConnection(seller, 'connection-test'))
      .rejects.toBeInstanceOf(BadGatewayException);
  });

  it('maps network failures to a gateway error', async () => {
    await expect(service.verifyTrendyolConnection(seller, 'connection-test'))
      .rejects.toBeInstanceOf(BadGatewayException);
  });

  it('keeps product variants together and distinguishes missing stock from zero', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      totalPages: 3,
      content: [{
        contentId: 42,
        title: 'Örnek ürün',
        productMainId: 'MODEL-42',
        lastModifiedBy: 'private-field',
        variants: [
          { barcode: '0001', stockCode: 'SKU-1', stock: { quantity: 0 }, price: { salePrice: 0 } },
          { barcode: '0002', stockCode: 'SKU-2', stock: {}, price: { salePrice: 150 } },
        ],
      }],
    })));

    await expect(service.listTrendyolProducts(seller, 'connection-test', 1))
      .resolves.toEqual({
        page: 1,
        hasMore: true,
        items: [{
          contentId: '42',
          title: 'Örnek ürün',
          productMainId: 'MODEL-42',
          variants: [
            { barcode: '0001', stockCode: 'SKU-1', sourceStock: 0, sourceSalePrice: 0 },
            { barcode: '0002', stockCode: 'SKU-2', sourceStock: null, sourceSalePrice: 150 },
          ],
        }],
      });

    const [url] = fetchMock.mock.calls[0];
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('size')).toBe('20');
  });

  it('rejects an out-of-range product page before looking up the connection', async () => {
    await expect(service.listTrendyolProducts(seller, 'connection-test', 500))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(findFirst).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an upstream variant without a barcode', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      content: [{ contentId: 42, title: 'Örnek ürün', variants: [{ stockCode: 'SKU-1' }] }],
    })));

    await expect(service.listTrendyolProducts(seller, 'connection-test', 0))
      .rejects.toBeInstanceOf(BadGatewayException);
  });

  const previewInput = {
    sku: 'nex-product',
    categoryPath: 'Ev > Tekstil',
    unitType: 'adet',
    moq: 10,
    basePrice: 90,
    stockQuantity: 20,
    variants: [{ barcode: '0001', sku: 'nex-variant', price: 95, stockQuantity: 0 }],
  };

  function sourceProductResponse() {
    return new Response(JSON.stringify({
      content: [{
        contentId: 42,
        title: 'Trendyol ürün adı',
        description: 'Ürün açıklaması',
        brand: { name: 'Örnek marka' },
        variants: [{
          barcode: '0001',
          attributes: [{ attributeValue: 'Mavi' }],
          stock: { quantity: 999 },
          price: { salePrice: 450 },
        }],
      }],
    }));
  }

  it('uses seller-entered Nex prices and stocks for the selected variant', async () => {
    fetchMock.mockResolvedValue(sourceProductResponse());
    createMarketplacePreview.mockResolvedValue({ id: 'preview-test' });

    await expect(service.previewTrendyolProduct(seller, 'connection-test', '42', previewInput))
      .resolves.toEqual({ id: 'preview-test' });

    expect(fetchMock.mock.calls[0][0].searchParams.get('contentId')).toBe('42');
    expect(createMarketplacePreview).toHaveBeenCalledWith(seller, {
      sourceLabel: 'Trendyol · Ürün 42',
      marketplaceOrigin: {
        provider: MarketplaceProvider.TRENDYOL,
        connectionId: 'connection-test',
        externalProductId: '42',
      },
      title: 'Trendyol ürün adı',
      description: 'Ürün açıklaması',
      brand: 'Örnek marka',
      sku: 'NEX-PRODUCT',
      categoryPath: 'Ev > Tekstil',
      unitType: 'adet',
      moq: 10,
      basePrice: 90,
      stockQuantity: 20,
      relatedRows: { variants: [{
        rowNumber: 1,
        raw: {
          parentSku: 'NEX-PRODUCT',
          name: 'Mavi',
          sku: 'NEX-VARIANT',
          barcode: '0001',
          manufacturerCode: null,
          price: 95,
          stockQuantity: 0,
          isActive: true,
          sortOrder: 0,
        },
      }] },
    });
  });

  it('does not create a preview for a barcode outside the returned product', async () => {
    fetchMock.mockResolvedValue(sourceProductResponse());

    await expect(service.previewTrendyolProduct(seller, 'connection-test', '42', {
      ...previewInput,
      variants: [{ ...previewInput.variants[0], barcode: 'other-barcode' }],
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(createMarketplacePreview).not.toHaveBeenCalled();
  });

  it('does not read Trendyol or create a preview for an unowned connection', async () => {
    findFirst.mockResolvedValue(null);

    await expect(service.previewTrendyolProduct(seller, 'other-connection', '42', previewInput))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(createMarketplacePreview).not.toHaveBeenCalled();
  });
});
