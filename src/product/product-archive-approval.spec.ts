import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { ProductService } from './product.service';
import { ProductRevisionService } from './product-revision.service';
import { AdminService } from '../admin/admin.service';

describe('Arsivlenen urun onay guvenligi', () => {
  it('normal urun onayi arsivlenmis urunu reddeder', async () => {
    const prisma = {
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'product-1',
          archivedAt: new Date(),
        }),
        update: jest.fn(),
      },
    };

    const service = Object.create(ProductService.prototype) as ProductService;
    (service as any).prisma = prisma;

    await expect(
      service.approve({ role: Role.ADMIN }, 'product-1'),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('normal urun onayi reddedilmis pazaryeri urununu guncellemez', async () => {
    const prisma = {
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'product-1',
          archivedAt: null,
          marketplaceRejectedAt: new Date('2026-12-03T00:00:00Z'),
        }),
        update: jest.fn(),
      },
    };

    const service = Object.create(ProductService.prototype) as ProductService;
    (service as any).prisma = prisma;

    await expect(
      service.approve({ role: Role.ADMIN }, 'product-1'),
    ).rejects.toThrow('Reddedilmiş pazaryeri ürünü onaylanamaz');

    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('admin paneli arsivlenmis urunu onaylayamaz', async () => {
    const prisma = {
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'product-1',
          archivedAt: new Date(),
        }),
        update: jest.fn(),
      },
    };

    const service = Object.create(AdminService.prototype) as AdminService;
    (service as any).prisma = prisma;

    await expect(
      service.approveProduct('product-1'),
    ).rejects.toThrow(NotFoundException);

    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('admin onayinda arsiv filtresi guncelleme aninda da kullanilir', async () => {
    const prisma = {
      productImportRow: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'product-1',
          archivedAt: null,
        }),
        update: jest.fn().mockResolvedValue({ id: 'product-1' }),
      },
    };

    const service = Object.create(AdminService.prototype) as AdminService;
    (service as any).prisma = prisma;

    await service.approveProduct('product-1');

    expect(prisma.product.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'product-1',
          archivedAt: null,
          marketplaceRejectedAt: null,
        },
      }),
    );
  });

  it('normal onayda arsiv filtresi guncelleme aninda da kullanilir', async () => {
    const prisma = {
      productImportRow: { findMany: jest.fn().mockResolvedValue([]) },
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'product-1',
          archivedAt: null,
        }),
        update: jest.fn().mockResolvedValue({ id: 'product-1' }),
      },
    };

    const service = Object.create(ProductService.prototype) as ProductService;
    (service as any).prisma = prisma;

    await service.approve({ role: Role.ADMIN }, 'product-1');

    expect(prisma.product.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'product-1',
          archivedAt: null,
          marketplaceRejectedAt: null,
        },
      }),
    );
  });

  it.each([true, false])(
    'pazaryeri urunu iki onay yolundan gecse de tek bildirim olusturur (yonetici ilk: %s)',
    async (adminFirst) => {
      const pendingProduct = {
        id: 'product-1',
        sellerId: 'seller-1',
        title: 'Toptan ürün',
        archivedAt: null,
        marketplaceRejectedAt: null,
        isApproved: false,
      };
      const approvedProduct = { ...pendingProduct, isApproved: true };
      const tx = {
        product: {
          updateMany: jest.fn()
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 }),
          findFirst: jest.fn().mockResolvedValue(approvedProduct),
        },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: 'seller-user-1' }]),
        },
        notification: {
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };
      const prisma = {
        product: {
          findUnique: jest.fn().mockResolvedValue(pendingProduct),
          update: jest.fn(),
        },
        productImportRow: {
          findMany: jest.fn().mockResolvedValue([{
            productId: pendingProduct.id,
            rawData: { marketplaceOrigin: { provider: 'TRENDYOL' } },
            job: { sellerId: pendingProduct.sellerId },
          }]),
        },
        $transaction: jest.fn(
          async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
        ),
      };

      const admin = Object.create(AdminService.prototype) as AdminService;
      const product = Object.create(ProductService.prototype) as ProductService;
      Object.assign(admin, { prisma });
      Object.assign(product, { prisma });
      const approveAsAdmin = () => admin.approveProduct(pendingProduct.id);
      const approveAsProduct = () => product.approve({ role: Role.ADMIN }, pendingProduct.id);
      const [first, second] = adminFirst
        ? [approveAsAdmin, approveAsProduct]
        : [approveAsProduct, approveAsAdmin];

      await expect(first()).resolves.toMatchObject({ isApproved: true });
      await expect(second()).resolves.toMatchObject({ isApproved: true });

      expect(prisma.product.update).not.toHaveBeenCalled();
      expect(tx.product.updateMany).toHaveBeenCalledTimes(2);
      expect(tx.product.updateMany).toHaveBeenCalledWith({
        where: {
          id: pendingProduct.id,
          archivedAt: null,
          isApproved: false,
          marketplaceRejectedAt: null,
        },
        data: { isApproved: true },
      });
      expect(tx.user.findMany).toHaveBeenCalledTimes(1);
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { companyId: pendingProduct.sellerId, role: Role.SELLER },
        select: { id: true },
      });
      expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
      expect(tx.notification.createMany).toHaveBeenCalledWith({
        data: [{
          userId: 'seller-user-1',
          type: 'SYSTEM',
          title: 'Ürününüz onaylandı',
          message: 'Toptan ürün yönetici tarafından onaylandı.',
          link: '/seller/products/import',
        }],
      });
    },
  );

  it('bekleyen revizyon arsivlenen urune uygulanamaz', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'product-1' }]),
      productRevision: {
        findUnique: jest.fn().mockResolvedValue({
          productId: 'product-1',
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'revision-1',
          productId: 'product-1',
          sellerId: 'seller-1',
          status: 'PENDING',
        }),
      },
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'product-1',
          sellerId: 'seller-1',
          isApproved: true,
          archivedAt: new Date(),
        }),
        update: jest.fn(),
      },
    };

    const prisma = {
      $transaction: jest.fn(
        async (callback: (tx: any) => Promise<any>) => callback(tx),
      ),
    };

    const service = Object.create(
      ProductRevisionService.prototype,
    ) as ProductRevisionService;

    (service as any).prisma = prisma;

    await expect(
      service.approveRevision(
        { id: 'admin-1', role: Role.ADMIN },
        'revision-1',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });
});
