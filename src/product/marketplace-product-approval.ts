import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';

export async function withMarketplaceOrigin<T extends { id: string; sellerId: string }>(
  prisma: PrismaService,
  products: T[],
) {
  if (products.length === 0) return [];

  const sellerByProduct = new Map(products.map((product) => [product.id, product.sellerId]));
  const rows = await prisma.productImportRow.findMany({
    where: {
      productId: { in: [...sellerByProduct.keys()] },
      action: 'NEW',
      processedAt: { not: null },
      job: { source: 'API' },
    },
    select: { productId: true, rawData: true, job: { select: { sellerId: true } } },
    orderBy: [{ processedAt: 'desc' }, { id: 'desc' }],
  });

  const origins = new Map<string, 'TRENDYOL' | 'N11' | 'AMAZON'>();
  for (const row of rows) {
    if (
      !row.productId ||
      origins.has(row.productId) ||
      sellerByProduct.get(row.productId) !== row.job.sellerId
    ) continue;

    const raw = row.rawData;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const origin = raw.marketplaceOrigin;
    if (!origin || typeof origin !== 'object' || Array.isArray(origin)) continue;
    const provider = origin.provider;
    if (provider === 'TRENDYOL' || provider === 'N11' || provider === 'AMAZON') {
      origins.set(row.productId, provider);
    }
  }

  return products.map((product) => ({
    ...product,
    marketplaceProvider: origins.get(product.id) ?? null,
  }));
}

export async function approveMarketplaceProduct<T extends Prisma.ProductInclude>(
  prisma: PrismaService,
  productId: string,
  include: T,
) {
  return prisma.$transaction(async (tx) => {
    const result = await tx.product.updateMany({
      where: { id: productId, archivedAt: null, isApproved: false, marketplaceRejectedAt: null },
      data: { isApproved: true },
    });

    if (result.count === 1) {
      await tx.product.updateMany({
        where: {
          id: productId,
          marketplaceResubmittedAt: { not: null },
          isActive: false,
        },
        data: { isActive: true },
      });
    }

    const product = await tx.product.findFirst({
      where: { id: productId, archivedAt: null },
      include,
    });

    if (!product) {
      throw new NotFoundException('Onaylanacak ürün bulunamadı');
    }

    if (product.marketplaceRejectedAt) {
      throw new BadRequestException('Reddedilmiş pazaryeri ürünü onaylanamaz');
    }

    if (result.count === 1) {
      const recipients = await tx.user.findMany({
        where: { companyId: product.sellerId, role: 'SELLER' },
        select: { id: true },
      });

      if (recipients.length) {
        await tx.notification.createMany({
          data: recipients.map(({ id }) => ({
            userId: id,
            type: 'SYSTEM',
            title: 'Ürününüz onaylandı',
            message: `${product.title} yönetici tarafından onaylandı.`,
            link: '/seller/products/import',
          })),
        });
      }
    }

    return product;
  });
}
