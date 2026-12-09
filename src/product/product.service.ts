import { approveMarketplaceProduct, withMarketplaceOrigin } from './marketplace-product-approval';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { CompanyStatus, Prisma, ProductAttributeType, Role } from '@prisma/client';
import {
  CreateProductDto,
  ProductAttributeValueDto,
  ProductVariantDto,
} from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import {
  normalizeProductLanguage,
  SUPPORTED_PRODUCT_LANGUAGES,
} from './product-language';
import { AiService } from '../ai/ai.service';
import { ProductCatalogService } from './product-catalog.service';
import { ProductRevisionService } from './product-revision.service';

@Injectable()
export class ProductService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly catalogService: ProductCatalogService,
    private readonly revisionService: ProductRevisionService,
  ) {}

  private async requireVerifiedSellerCompany(user: any) {
    if (user.role !== Role.SELLER) {
      throw new ForbiddenException('Bu işlem yalnızca satıcı firmalar içindir');
    }

    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        id: true,
        status: true,
        verified: true,
      },
    });

    if (!company) {
      throw new NotFoundException('Satıcı firması bulunamadı');
    }

    if (company.status !== CompanyStatus.APPROVED) {
      throw new ForbiddenException(
        'Firmanız onaylanmadan ürün işlemi yapamazsınız',
      );
    }

    if (!company.verified) {
      throw new ForbiddenException(
        'Firma doğrulaması tamamlanmadan ürün işlemi yapamazsınız',
      );
    }

    return company;
  }

  private applyTranslation(product: any) {
    const productTranslation = product.translations?.[0];
    const categoryTranslation = product.category?.translations?.[0];

    const {
      translations: _productTranslations,
      category,
      ...rest
    } = product;

    return {
      ...rest,
      title: productTranslation?.title || product.title,
      description:
        productTranslation?.description ?? product.description,
      category: category
        ? {
            ...category,
            name: categoryTranslation?.name || category.name,
            translations: undefined,
          }
        : category,
    };
  }

  async list(query: {
  categoryId?: string;
  sellerId?: string;
  q?: string;
  minPrice?: string;
  maxPrice?: string;
  minMoq?: string;
  maxMoq?: string;
  city?: string;
  verified?: string;
  lang?: string;
}) {
  const {
    categoryId,
    sellerId,
    q,
    minPrice,
    maxPrice,
    minMoq,
    maxMoq,
    city,
    verified,
    lang,
  } = query;

    const language = normalizeProductLanguage(lang);

    let categoryFilter = {};

    if (categoryId) {
      const childCategories = await this.prisma.category.findMany({
        where: {
          parentId: categoryId,
        },
        select: {
          id: true,
        },
      });

      const categoryIds = [categoryId, ...childCategories.map((c) => c.id)];

      categoryFilter = {
        categoryId: {
          in: categoryIds,
        },
      };
    }

    const products = await this.prisma.product.findMany({
      where: {
        archivedAt: null,
        isActive: true,
        isApproved: true,
        ...categoryFilter,
        ...(q
          ? {
              OR: [
                {
                  sku: {
                    equals: q.trim(),
                    mode: 'insensitive',
                  },
                },
                {
                  variants: {
                    some: {
                      isActive: true,
                      sku: {
                        equals: q.trim(),
                        mode: 'insensitive',
                      },
                    },
                  },
                },
                {
                  title: {
                    contains: q,
                    mode: 'insensitive',
                  },
                },
                {
                  translations: {
                    some: {
                      language,
                      OR: [
                        {
                          title: {
                            contains: q,
                            mode: 'insensitive',
                          },
                        },
                        {
                          description: {
                            contains: q,
                            mode: 'insensitive',
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            }
          : {}),
        ...(sellerId ? { sellerId } : {}),
        ...(minPrice || maxPrice
  ? {
      basePrice: {
        ...(minPrice ? { gte: Number(minPrice) } : {}),
        ...(maxPrice ? { lte: Number(maxPrice) } : {}),
      },
    }
  : {}),
...(minMoq || maxMoq
  ? {
      moq: {
        ...(minMoq ? { gte: Number(minMoq) } : {}),
        ...(maxMoq ? { lte: Number(maxMoq) } : {}),
      },
    }
  : {}),
...(city || verified
  ? {
      seller: {
        ...(city ? { city: { contains: city } } : {}),
        ...(verified === "true" ? { verified: true } : {}),
      },
    }
  : {}),
      },
      select: {
        id: true,
        categoryId: true,
        title: true,
        description: true,
        imageUrl: true,
        country: true,
        city: true,
        sku: true,
        brandId: true,
        barcode: true,
        manufacturerCode: true,
        unitType: true,
        moq: true,
        quantityStep: true,
        basePrice: true,
        leadTimeDays: true,
        stockType: true,
        stockQuantity: true,
        vatRate: true,
        rfqEnabled: true,
        isActive: true,
        isApproved: true,
        createdAt: true,
        updatedAt: true,
        translations: {
          where: { language },
          take: 1,
        },
        category: {
          include: {
            translations: {
              where: { language },
              take: 1,
            },
          },
        },
        brand: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return products.map((product) => this.applyTranslation(product));
  }

  async listByCategory(categoryId: string, lang?: string) {
    const language = normalizeProductLanguage(lang);

    const childCategories = await this.prisma.category.findMany({
      where: {
        parentId: categoryId,
      },
      select: {
        id: true,
      },
    });

    const categoryIds = [categoryId, ...childCategories.map((c) => c.id)];

    const products = await this.prisma.product.findMany({
      where: {
        archivedAt: null,
        categoryId: {
          in: categoryIds,
        },
        isActive: true,
        isApproved: true,
      },
      select: {
        id: true,
        categoryId: true,
        title: true,
        description: true,
        imageUrl: true,
        country: true,
        city: true,
        sku: true,
        brandId: true,
        barcode: true,
        manufacturerCode: true,
        unitType: true,
        moq: true,
        quantityStep: true,
        basePrice: true,
        leadTimeDays: true,
        stockType: true,
        stockQuantity: true,
        vatRate: true,
        rfqEnabled: true,
        isActive: true,
        isApproved: true,
        createdAt: true,
        updatedAt: true,
        translations: {
          where: { language },
          take: 1,
        },
        category: {
          include: {
            translations: {
              where: { language },
              take: 1,
            },
          },
        },
        brand: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return products.map((product) => this.applyTranslation(product));
  }

  async updateVariantStockThreshold(
    user: any,
    productId: string,
    variantId: string,
    threshold: number | null,
  ) {
    await this.requireVerifiedSellerCompany(user);

    if (
      threshold !== null &&
      (
        typeof threshold !== 'number' ||
        !Number.isInteger(threshold) ||
        threshold < 0 ||
        threshold > 2147483647
      )
    ) {
      throw new BadRequestException(
        'Kritik stok seviyesi 0 veya daha büyük bir tam sayı olmalıdır',
      );
    }

    const variant = await this.prisma.productVariant.findFirst({
      where: {
        id: variantId,
        productId,
        product: {
          sellerId: user.companyId,
        },
      },
      select: {
        id: true,
        minStockThreshold: true,
      },
    });

    if (!variant) {
      throw new NotFoundException(
        'Varyant bulunamadı veya bu firmaya ait değil',
      );
    }

    if (variant.minStockThreshold === threshold) {
      return {
        id: variant.id,
        minStockThreshold: threshold,
      };
    }

    const result = await this.prisma.productVariant.updateMany({
      where: {
        id: variant.id,
        productId,
        product: {
          sellerId: user.companyId,
        },
        minStockThreshold: variant.minStockThreshold,
      },
      data: {
        minStockThreshold: threshold,
        stockAlertActive: false,
      },
    });

    if (result.count !== 1) {
      throw new BadRequestException(
        'Varyant stok eşiği eşzamanlı değiştirildi. Yeniden yükleyin.',
      );
    }

    return {
      id: variant.id,
      minStockThreshold: threshold,
    };
  }

  async recordProductEngagement(
    user: { role: Role; companyId?: string },
    productId: string,
    kind: unknown,
  ) {
    if (user.role !== Role.BUYER || !user.companyId) {
      throw new ForbiddenException('Ürün etkileşimi için alıcı oturumu gerekli');
    }

    if (kind !== 'VIEW' && kind !== 'ADD_TO_CART') {
      throw new BadRequestException('Ürün etkileşim türü geçersiz');
    }

    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        sellerId: { not: user.companyId },
        isActive: true,
        isApproved: true,
        archivedAt: null,
        marketplaceRejectedAt: null,
      },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException('Yayındaki ürün bulunamadı');
    }

    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
    const day = new Date(Date.UTC(part('year'), part('month') - 1, part('day')));

    await this.prisma.productEngagement.createMany({
      data: [{ productId: product.id, buyerId: user.companyId, day, kind }],
      skipDuplicates: true,
    });

    return { ok: true };
  }

  async listMine(user: any) {
    if (user.role !== Role.SELLER) {
      throw new ForbiddenException('Sadece SELLER kendi ürünlerini görebilir');
    }

    const products = await this.prisma.product.findMany({
      where: {
        sellerId: user.companyId,
        archivedAt: null,
      },
      include: {
        category: true,
        brand: true,
        variants: {
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
        attributeValues: {
          include: {
            attribute: {
              include: {
                options: {
                  where: { isActive: true },
                  orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                },
              },
            },
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
        },
        seller: {
          select: {
            id: true,
            name: true,
            verified: true,
            status: true,
            email: true,
            role: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const candidates = products.filter((item) =>
      item.isApproved && !item.marketplaceRejectedAt,
    );
    const itemsWithOrigin = await withMarketplaceOrigin(this.prisma, candidates);
    const providerByProductId = new Map(
      itemsWithOrigin.map((item) => [item.id, item.marketplaceProvider]),
    );

    return products.map((item) => {
      const provider = providerByProductId.get(item.id);
      return {
        ...item,
        n11StockPreviewAvailable: provider === 'N11' && item.variants.length === 0,
        trendyolStockPreviewAvailable: provider === 'TRENDYOL' &&
          item.variants.some((variant) => variant.isActive),
      };
    });
  }

  async getMineOne(user: any, productId: string) {
    if (user.role !== Role.SELLER || !user.companyId) {
      throw new ForbiddenException('Sadece SELLER kendi ürününü görüntüleyebilir');
    }

    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        sellerId: user.companyId,
        archivedAt: null,
      },
      include: {
        category: true,
        brand: true,
        variants: {
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
        attributeValues: {
          include: {
            attribute: {
              include: {
                options: {
                  where: { isActive: true },
                  orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                },
              },
            },
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
        },
        seller: {
          select: {
            id: true,
            name: true,
            verified: true,
            status: true,
            email: true,
            role: true,
          },
        },
      },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    return product;
  }

  async listMyProductRevisions(user: any, productId: string) {
    if (user.role !== Role.SELLER || !user.companyId) {
      throw new ForbiddenException(
        'Revizyon geçmişini yalnızca satıcılar görüntüleyebilir',
      );
    }

    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        sellerId: user.companyId,
      },
      select: { id: true },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    const revisions = await this.prisma.productRevision.findMany({
      where: {
        productId: product.id,
        sellerId: user.companyId,
      },
      select: {
        id: true,
        status: true,
        proposedData: true,
        rejectionReason: true,
        reviewedAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const brandIds = [...new Set(
      revisions
        .map((revision) => {
          const data = revision.proposedData;
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return null;
          }
          const brandId = (data as Record<string, unknown>).brandId;
          return typeof brandId === 'string' ? brandId : null;
        })
        .filter((id): id is string => Boolean(id)),
    )];

    const brands = brandIds.length
      ? await this.prisma.brand.findMany({
          where: { id: { in: brandIds } },
          select: { id: true, name: true },
        })
      : [];

    const brandNames = new Map(brands.map((brand) => [brand.id, brand.name]));

    return revisions.map((revision) => {
      const data = revision.proposedData;
      const brandId =
        data && typeof data === 'object' && !Array.isArray(data)
          ? (data as Record<string, unknown>).brandId
          : null;

      return {
        ...revision,
        brandName:
          typeof brandId === 'string'
            ? brandNames.get(brandId) ?? null
            : null,
      };
    });
  }

  async listPending(user: any) {
    if (user.role !== Role.ADMIN) {
      throw new ForbiddenException('Sadece ADMIN bekleyen ürünleri görebilir');
    }

    return this.prisma.product.findMany({
      where: {
        archivedAt: null,
        isApproved: false,
      },
      include: {
        category: true,
        brand: true,
        variants: {
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
        attributeValues: {
          include: {
            attribute: {
              include: {
                options: {
                  where: { isActive: true },
                  orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                },
              },
            },
          },
        },
        seller: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            status: true,
            verified: true,
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getOne(id: string, lang?: string) {
    const language = normalizeProductLanguage(lang);

    const product = await this.prisma.product.findFirst({
      where: {
        id,
        isActive: true,
        isApproved: true,
        archivedAt: null,
      },
      select: {
        id: true,
        categoryId: true,
        title: true,
        description: true,
        imageUrl: true,
        country: true,
        city: true,
        sku: true,
        brandId: true,
        barcode: true,
        manufacturerCode: true,
        unitType: true,
        moq: true,
        quantityStep: true,
        basePrice: true,
        leadTimeDays: true,
        stockType: true,
        stockQuantity: true,
        reservedQuantity: true,
        vatRate: true,
        rfqEnabled: true,
        isActive: true,
        isApproved: true,
        createdAt: true,
        updatedAt: true,
        translations: {
          where: { language },
          take: 1,
        },
        category: {
          include: {
            translations: {
              where: { language },
              take: 1,
            },
          },
        },
        brand: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
        variants: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
        _count: {
          select: { variants: true },
        },
        attributeValues: {
          include: {
            attribute: {
              include: {
                translations: {
                  where: { language },
                  take: 1,
                },
                options: {
                  where: { isActive: true },
                  include: {
                    translations: {
                      where: { language },
                      take: 1,
                    },
                  },
                  orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                },
              },
            },
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    const translated = this.applyTranslation(product);
    const {
      _count,
      reservedQuantity,
      minStockThreshold,
      stockAlertActive,
      ...publicProduct
    } = translated;

    return {
      ...publicProduct,
      hasVariants: product._count.variants > 0,
      availableStock:
        product.stockQuantity === null
          ? null
          : Math.max(
              0,
              product.stockQuantity - product.reservedQuantity,
            ),
      variants: product.variants.map(
        ({ reservedQuantity, minStockThreshold, stockAlertActive, ...variant }) => ({
          ...variant,
          availableStock:
            variant.stockQuantity === null
              ? null
              : Math.max(
                  0,
                  variant.stockQuantity - reservedQuantity,
                ),
        }),
      ),
    };
  }

  async reportProduct(
    user: any,
    productId: string,
    body: { reason: string; note?: string },
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        sellerId: true,
      },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    if (product.sellerId === user.companyId) {
      throw new ForbiddenException('Kendi ürününüzü bildiremezsiniz');
    }

    const reason = body?.reason?.trim();

    if (!reason) {
      throw new BadRequestException('Bildirim nedeni zorunludur');
    }

    return this.prisma.productReport.create({
      data: {
        productId,
        reporterId: user.id,
        reason,
        note: body?.note?.trim() || null,
      },
      select: {
        id: true,
        reason: true,
        note: true,
        status: true,
        createdAt: true,
      },
    });
  }

  private async generateProductTranslations(product: {
    id: string;
    title: string;
    description: string | null;
    sourceLanguage: string;
  }) {
    const sourceLanguage = normalizeProductLanguage(product.sourceLanguage);

    const targetLanguages = SUPPORTED_PRODUCT_LANGUAGES.filter(
      (language) => language !== sourceLanguage,
    );

    await Promise.allSettled(
      targetLanguages.map(async (targetLanguage) => {
        const translated = await this.aiService.translateProductContent({
          sourceLanguage,
          targetLanguage,
          title: product.title,
          description: product.description,
        });

        if (!translated.title) {
          return;
        }

        await this.prisma.productTranslation.upsert({
          where: {
            productId_language: {
              productId: product.id,
              language: targetLanguage,
            },
          },
          update: {
            title: translated.title,
            description: translated.description,
          },
          create: {
            productId: product.id,
            language: targetLanguage,
            title: translated.title,
            description: translated.description,
          },
        });
      }),
    );
  }

  async create(user: any, body: CreateProductDto) {
    await this.requireVerifiedSellerCompany(user);

    const product = await this.prisma.$transaction(async (tx) => {
      const brandId = await this.catalogService.validateBrand(tx, body.brandId);
      const attributeValues = await this.catalogService.validateAttributeValues(
        tx,
        body.categoryId || null,
        body.attributeValues ?? [],
        true,
      );
      const variants = this.catalogService.normalizeVariants(body.variants ?? []);

      return tx.product.create({
        data: {
          sellerId: user.companyId,
          categoryId: body.categoryId || null,
          title: body.title,
          description: body.description || null,
          sourceLanguage: normalizeProductLanguage(body.sourceLanguage),
          imageUrl: body.imageUrl || null,
          country: body.country || null,
          city: body.city || null,
          sku: body.sku?.trim().toUpperCase() || null,
          brandId,
          barcode: body.barcode?.trim() || null,
          manufacturerCode: body.manufacturerCode?.trim() || null,
          unitType: body.unitType,
          moq: body.moq,
          quantityStep: body.quantityStep ?? 1,
          basePrice: body.basePrice,
          leadTimeDays: body.leadTimeDays || null,
          stockType: body.stockType || null,
          stockQuantity:
            body.stockQuantity !== undefined && body.stockQuantity !== null
              ? Number(body.stockQuantity)
              : null,
          minStockThreshold: body.minStockThreshold ?? null,
          vatRate: body.vatRate ?? null,
          rfqEnabled: body.rfqEnabled ?? true,
          isActive: true,
          isApproved: false,
          variants: {
            create: variants,
          },
          attributeValues: {
            create: attributeValues,
          },
        },
        include: {
          category: true,
          brand: true,
          variants: {
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          },
          attributeValues: {
            include: {
              attribute: {
                include: {
                  options: {
                    where: { isActive: true },
                    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                  },
                },
              },
            },
          },
          images: {
            orderBy: { sortOrder: 'asc' },
          },
          seller: {
            select: {
              id: true,
              name: true,
              verified: true,
              status: true,
              rating: true,
              reviewCount: true,
              city: true,
              responseTime: true,
            },
          },
        },
      });
    });

    await this.generateProductTranslations({
      id: product.id,
      title: product.title,
      description: product.description,
      sourceLanguage: product.sourceLanguage,
    });

    return product;
  }

  async addImages(user: any, id: string, body: any) {
    await this.requireVerifiedSellerCompany(user);

    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    if (product.sellerId !== user.companyId) {
      throw new ForbiddenException('Bu ürün size ait değil');
    }

    const images = Array.isArray(body?.images) ? body.images : [];

    if (images.length === 0) {
      throw new BadRequestException('Eklenecek görsel bulunamadı');
    }

    if (product.isApproved) {
      const revision = await this.revisionService.savePendingRevision(
        user.companyId,
        id,
        {
          images: images.map((img: any) => ({
            url: img.url,
            isCover: Boolean(img.isCover),
          })),
        },
        { appendImages: true },
      );

      return {
        message: 'Görsel ekleme işlemi yönetici onayına gönderildi',
        revisionId: revision.id,
        revisionStatus: revision.status,
      };
    }

    await this.prisma.productImage.createMany({
      data: images.map((img: any, index: number) => ({
        productId: id,
        url: img.url,
        sortOrder: img.sortOrder ?? index,
        isCover: img.isCover ?? index === 0,
      })),
    });

    const coverImage =
      images.find((img: any) => img.isCover)?.url || images[0]?.url || null;

    if (coverImage) {
      await this.prisma.product.update({
        where: { id },
        data: {
          imageUrl: coverImage,
        },
      });
    }

    return this.prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        images: {
          orderBy: { sortOrder: 'asc' },
        },
        seller: {
          select: {
            id: true,
            name: true,
            verified: true,
            status: true,
            rating: true,
            reviewCount: true,
            city: true,
            responseTime: true,
          },
        },
      },
    });
  }

  async replaceImages(user: any, id: string, body: any) {
    await this.requireVerifiedSellerCompany(user);

    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    if (product.sellerId !== user.companyId) {
      throw new ForbiddenException('Bu ürün size ait değil');
    }

    const rawImages = Array.isArray(body?.images) ? body.images : [];

    const images = rawImages
      .filter(
        (img: any) =>
          img &&
          typeof img.url === 'string' &&
          img.url.trim().length > 0,
      )
      .map((img: any, index: number) => ({
        url: img.url.trim(),
        sortOrder: index,
        isCover: Boolean(img.isCover),
      }));

    if (images.length > 0) {
      const requestedCoverIndex = images.findIndex((img) => img.isCover);
      const coverIndex = requestedCoverIndex >= 0 ? requestedCoverIndex : 0;

      images.forEach((img, index) => {
        img.isCover = index === coverIndex;
      });
    }

    if (product.isApproved) {
      const revision = await this.revisionService.savePendingRevision(
        user.companyId,
        id,
        {
          images: images.map((img) => ({
            url: img.url,
            isCover: img.isCover,
          })),
        },
      );

      return {
        message: 'Görsel değişiklikleri yönetici onayına gönderildi',
        revisionId: revision.id,
        revisionStatus: revision.status,
      };
    }

    const coverImage =
      images.find((img) => img.isCover)?.url || null;

    await this.prisma.$transaction(async (tx) => {
      await tx.productImage.deleteMany({
        where: { productId: id },
      });

      if (images.length > 0) {
        await tx.productImage.createMany({
          data: images.map((img) => ({
            productId: id,
            url: img.url,
            sortOrder: img.sortOrder,
            isCover: img.isCover,
          })),
        });
      }

      await tx.product.update({
        where: { id },
        data: {
          imageUrl: coverImage,
        },
      });
    });

    return this.prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        images: {
          orderBy: { sortOrder: 'asc' },
        },
        seller: {
          select: {
            id: true,
            name: true,
            verified: true,
            status: true,
            rating: true,
            reviewCount: true,
            city: true,
            responseTime: true,
          },
        },
      },
    });
  }

  async update(user: any, id: string, body: UpdateProductDto) {
    await this.requireVerifiedSellerCompany(user);

    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    if (product.sellerId !== user.companyId) {
      throw new ForbiddenException('Bu ürün size ait değil');
    }

    if (product.archivedAt) {
      throw new BadRequestException('Silinmiş ürün güncellenemez');
    }

    if (product.isApproved) {
      const immediateFields = new Set([
        'basePrice', 'stockQuantity', 'minStockThreshold', 'isActive',
      ]);

      const contentData = Object.fromEntries(
        Object.entries(body).filter(
          ([key, value]) => value !== undefined && !immediateFields.has(key),
        ),
      );

      const immediateData = Object.fromEntries(
        Object.entries(body).filter(
          ([key, value]) => value !== undefined && immediateFields.has(key),
        ),
      );

      if (Object.keys(contentData).length > 0) {
        if (Object.keys(immediateData).length > 0) {
          throw new BadRequestException(
            'İçerik değişikliklerini fiyat ve stok güncellemelerinden ayrı gönderin',
          );
        }

        const revision = await this.revisionService.savePendingRevision(
          user.companyId,
          id,
          contentData,
        );

        return {
          message: 'İçerik değişikliği yönetici onayına gönderildi',
          revisionId: revision.id,
          revisionStatus: revision.status,
        };
      }
    }

    const contentChanged =
      body.title !== undefined || body.description !== undefined;

    const thresholdPatch = planProductStockThresholdUpdate(
      product.minStockThreshold,
      body.minStockThreshold,
    );

    const updatedProduct = await this.prisma.$transaction(async (tx) => {
      const effectiveCategoryId =
        body.categoryId !== undefined
          ? body.categoryId || null
          : product.categoryId;

      const categoryChanged =
        body.categoryId !== undefined &&
        effectiveCategoryId !== product.categoryId;

      let brandId: string | null | undefined;
      if (body.brandId !== undefined) {
        brandId = await this.catalogService.validateBrand(tx, body.brandId || null);
      }

      let attributeValues:
        | Awaited<ReturnType<ProductCatalogService['validateAttributeValues']>>
        | undefined;

      if (body.attributeValues !== undefined || categoryChanged) {
        attributeValues = await this.catalogService.validateAttributeValues(
          tx,
          effectiveCategoryId,
          body.attributeValues ?? [],
          true,
        );
      }

      const variants =
        body.variants !== undefined
          ? this.catalogService.normalizeVariants(body.variants)
          : undefined;

      const stockUpdate = await tx.product.updateMany({
        where: {
          id,
          sellerId: user.companyId,
          ...thresholdPatch.where,
          ...(body.stockQuantity !== undefined &&
          body.stockQuantity !== null
            ? {
                reservedQuantity: {
                  lte: Number(body.stockQuantity),
                },
              }
            : {}),
        },
        data: {
          ...(body.categoryId !== undefined
            ? { categoryId: effectiveCategoryId }
            : {}),
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined
            ? { description: body.description || null }
            : {}),
          ...(body.imageUrl !== undefined
            ? { imageUrl: body.imageUrl || null }
            : {}),
          ...(body.sku !== undefined
            ? { sku: body.sku?.trim().toUpperCase() || null }
            : {}),
          ...(body.brandId !== undefined ? { brandId: brandId ?? null } : {}),
          ...(body.barcode !== undefined
            ? { barcode: body.barcode?.trim() || null }
            : {}),
          ...(body.manufacturerCode !== undefined
            ? { manufacturerCode: body.manufacturerCode?.trim() || null }
            : {}),
          ...(body.unitType !== undefined ? { unitType: body.unitType } : {}),
          ...(body.moq !== undefined ? { moq: body.moq } : {}),
          ...(body.quantityStep !== undefined
            ? { quantityStep: body.quantityStep }
            : {}),
          ...(body.basePrice !== undefined ? { basePrice: body.basePrice } : {}),
          ...(body.leadTimeDays !== undefined
            ? { leadTimeDays: body.leadTimeDays || null }
            : {}),
          ...(body.stockType !== undefined
            ? { stockType: body.stockType || null }
            : {}),
          ...(body.stockQuantity !== undefined
            ? {
                stockQuantity:
                  body.stockQuantity === null
                    ? null
                    : Number(body.stockQuantity),
              }
            : {}),
          ...thresholdPatch.data,
          ...(body.vatRate !== undefined
            ? { vatRate: body.vatRate ?? null }
            : {}),
          ...(body.rfqEnabled !== undefined
            ? { rfqEnabled: body.rfqEnabled }
            : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });

      if (stockUpdate.count !== 1) {
        throw new BadRequestException(
          'Ürün güncellenemedi veya stok mevcut rezervasyonlardan düşük',
        );
      }

      if (attributeValues !== undefined) {
        await tx.productAttributeValue.deleteMany({
          where: { productId: id },
        });

        if (attributeValues.length > 0) {
          await tx.productAttributeValue.createMany({
            data: attributeValues.map((value) => ({
              productId: id,
              ...value,
            })),
          });
        }
      }

      if (variants !== undefined) {
        const existingVariantOrder = await tx.order.findFirst({
          where: {
            productId: id,
            variantId: { not: null },
          },
          select: { id: true },
        });

        if (existingVariantOrder) {
          throw new BadRequestException(
            'Sipariş geçmişi olan ürünün varyantları silinip yeniden oluşturulamaz',
          );
        }

        const reservedVariant = await tx.productVariant.findFirst({
          where: {
            productId: id,
            reservedQuantity: { gt: 0 },
          },
          select: { id: true },
        });

        if (reservedVariant) {
          throw new BadRequestException(
            'Stok rezervasyonu bulunan varyantlar silinemez',
          );
        }

        await tx.productVariant.deleteMany({
          where: { productId: id },
        });

        if (variants.length > 0) {
          await tx.productVariant.createMany({
            data: variants.map((variant) => ({
              productId: id,
              ...variant,
            })),
          });
        }
      }

      return tx.product.findUniqueOrThrow({
        where: { id },
        include: {
          category: true,
          brand: true,
          variants: {
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          },
          attributeValues: {
            include: {
              attribute: {
                include: {
                  options: {
                    where: { isActive: true },
                    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                  },
                },
              },
            },
          },
          images: {
            orderBy: { sortOrder: 'asc' },
          },
          seller: {
            select: {
              id: true,
              name: true,
              verified: true,
              status: true,
              rating: true,
              reviewCount: true,
              city: true,
              responseTime: true,
            },
          },
        },
      });
    });

    if (contentChanged) {
      await this.generateProductTranslations({
        id: updatedProduct.id,
        title: updatedProduct.title,
        description: updatedProduct.description,
        sourceLanguage: updatedProduct.sourceLanguage,
      });
    }

    return updatedProduct;
  }


  async archiveMine(user: any, id: string) {
    await this.requireVerifiedSellerCompany(user);

    return this.prisma.$transaction(async (tx) => {
      // Siparis olusturma ile ayni ana urun kilidini kullan.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Product"
        WHERE "id" = ${id}
          AND "sellerId" = ${user.companyId}
        FOR UPDATE
      `;

      if (locked.length !== 1) {
        throw new NotFoundException('Ürün bulunamadı');
      }

      const product = await tx.product.findFirst({
        where: {
          id,
          sellerId: user.companyId,
        },
        select: {
          id: true,
          archivedAt: true,
        },
      });

      if (!product) {
        throw new NotFoundException('Ürün bulunamadı');
      }

      if (product.archivedAt) {
        return {
          id,
          archived: true,
          message: 'Ürün zaten arşivlenmiş',
        };
      }

      const result = await tx.product.updateMany({
        where: {
          id,
          sellerId: user.companyId,
          archivedAt: null,
          reservedQuantity: 0,
          variants: {
            none: {
              reservedQuantity: { gt: 0 },
            },
          },
        },
        data: {
          archivedAt: new Date(),
          isActive: false,
          stockAlertActive: false,
        },
      });

      if (result.count !== 1) {
        throw new BadRequestException(
          'Ürün silinemedi. Açık stok rezervasyonu veya durum değişikliği olabilir',
        );
      }

      return {
        id,
        archived: true,
        message: 'Ürün arşivlendi',
      };
    });
  }

  async resubmitMarketplaceProduct(user: any, id: string) {
    await this.requireVerifiedSellerCompany(user);

    const product = await this.prisma.product.findFirst({
      where: { id, sellerId: user.companyId, archivedAt: null },
      select: {
        isApproved: true,
        marketplaceRejectedAt: true,
        marketplaceRejectionReason: true,
        updatedAt: true,
      },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    if (product.isApproved || !product.marketplaceRejectedAt) {
      throw new BadRequestException(
        'Yalnızca reddedilmiş pazaryeri ürünleri yeniden onaya gönderilebilir',
      );
    }

    const marketplaceResubmittedAt = new Date();
    const result = await this.prisma.product.updateMany({
      where: {
        id,
        sellerId: user.companyId,
        archivedAt: null,
        isApproved: false,
        marketplaceRejectedAt: product.marketplaceRejectedAt,
        updatedAt: product.updatedAt,
      },
      data: {
        marketplacePreviousRejectedAt: product.marketplaceRejectedAt,
        marketplacePreviousRejectionReason: product.marketplaceRejectionReason,
        marketplaceRejectedAt: null,
        marketplaceRejectionReason: null,
        marketplaceResubmittedAt,
        isActive: false,
      },
    });

    if (result.count !== 1) {
      throw new BadRequestException(
        'Ürün durumu değişti. Sayfayı yenileyip yeniden deneyin',
      );
    }

    return { id, status: 'PENDING', marketplaceResubmittedAt };
  }

  async approve(user: any, id: string) {
    if (user.role !== Role.ADMIN) {
      throw new ForbiddenException('Sadece ADMIN ürün onaylayabilir');
    }

    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Ürün bulunamadı');
    }

    if (product.marketplaceRejectedAt) {
      throw new BadRequestException('Reddedilmiş pazaryeri ürünü onaylanamaz');
    }

    if (product.archivedAt) {
      throw new BadRequestException(
        'Arşivlenmiş ürün yeniden onaylanamaz',
      );
    }

    const include = {
      category: true,
      images: {
        orderBy: { sortOrder: 'asc' },
      },
      seller: {
        select: {
          id: true,
          name: true,
          verified: true,
          status: true,
          rating: true,
          reviewCount: true,
          city: true,
          responseTime: true,
        },
      },
    } as const;

    if (!product.isApproved) {
      const [withSource] = await withMarketplaceOrigin(this.prisma, [product]);
      if (withSource.marketplaceProvider) {
        return approveMarketplaceProduct(this.prisma, id, include);
      }
    }

    return this.prisma.product.update({
      where: {
        id,
        archivedAt: null,
        marketplaceRejectedAt: null,
      },
      data: {
        isApproved: true,
      },
      include,
    });
  }
}

export function planProductStockThresholdUpdate(
  previous: number | null,
  next: number | null | undefined,
): {
  where: { minStockThreshold?: number | null };
  data: {
    minStockThreshold?: number | null;
    stockAlertActive?: boolean;
  };
} {
  if (next === undefined || next === previous) {
    return { where: {}, data: {} };
  }

  return {
    where: { minStockThreshold: previous },
    data: {
      minStockThreshold: next,
      stockAlertActive: false,
    },
  };
}
