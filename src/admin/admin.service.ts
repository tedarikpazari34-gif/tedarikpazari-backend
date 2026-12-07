import { approveMarketplaceProduct, withMarketplaceOrigin } from '../product/marketplace-product-approval';
import { BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CompanyStatus, VerificationStatus } from '@prisma/client';

@Injectable()
export class AdminService {
  constructor(private prisma: PrismaService) {}

  async approveCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.company.update({
      where: { id: companyId },
      data: { status: CompanyStatus.APPROVED },
    });
  }

  async blockCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.company.update({
      where: { id: companyId },
      data: { status: CompanyStatus.BLOCKED },
    });
  }

  async listCompanies() {
    const companies = await this.prisma.company.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        address: true,
        taxNumber: true,
        taxOffice: true,
        website: true,
        city: true,
        role: true,
        status: true,
        verified: true,
        createdAt: true,
        iyzicoSubMerchantKey: true,
        iyzicoSubMerchantPendingAt: true,
        users: {
          where: {
            role: "ADMIN",
          },
          select: {
            id: true,
            role: true,
            email: true,
          },
          take: 1,
        },
        products: {
          select: {
            id: true,
            title: true,
            imageUrl: true,
            basePrice: true,
            isApproved: true,
            createdAt: true,
            images: {
              select: {
                url: true,
                isCover: true,
              },
              orderBy: {
                sortOrder: "asc",
              },
            },
          },
          orderBy: {
            createdAt: "desc",
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return companies.map((company) => {
      const productCount = company.products.length;
      const approvedProductCount = company.products.filter(
        (product) => product.isApproved,
      ).length;
      const pendingProductCount = productCount - approvedProductCount;
      const lastProductAt = company.products[0]?.createdAt ?? null;

      const {
        products,
        iyzicoSubMerchantKey,
        iyzicoSubMerchantPendingAt,
        ...companyData
      } = company;

      return {
        ...companyData,
        iyzicoOnboardingCompleted: Boolean(iyzicoSubMerchantKey),
        iyzicoOnboardingPending: Boolean(iyzicoSubMerchantPendingAt),
        productCount,
        approvedProductCount,
        pendingProductCount,
        lastProductAt,
        products,
      };
    });
  }

  async verifyCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.company.update({
      where: { id: companyId },
      data: { verified: true },
    });
  }

  async unverifyCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.company.update({
      where: { id: companyId },
      data: { verified: false },
    });
  }

  async listStockPriceJobs() {
    const limit = 50;
    const jobs = await this.prisma.productImportJob.findMany({
      where: { source: 'STOCK_PRICE' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        status: true,
        createdAt: true,
        completedAt: true,
        totalRows: true,
        processedRows: true,
        updateRows: true,
        unchangedRows: true,
        errorRows: true,
        seller: { select: { id: true, name: true } },
        rows: {
          where: { action: 'ERROR' },
          orderBy: { rowNumber: 'asc' },
          take: 10,
          select: { rowNumber: true, sku: true, errors: true },
        },
      },
    });

    return { items: jobs.slice(0, limit), hasMore: jobs.length > limit };
  }

  async listMarketplaceStockChecks() {
    const limit = 50;
    const rows = await this.prisma.marketplaceStockCheck.findMany({
      orderBy: [{ lastAttemptAt: { sort: 'desc', nulls: 'last' } }, { connectionId: 'asc' }],
      take: limit + 1,
      select: {
        connectionId: true,
        isActive: true,
        intervalMinutes: true,
        nextCheckAt: true,
        lastAttemptAt: true,
        lastCheckedAt: true,
        lastErrorCode: true,
        connection: {
          select: {
            provider: true,
            externalStoreId: true,
            seller: { select: { id: true, name: true } },
          },
        },
      },
    });

    return { items: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  async listVerificationRequests() {
    return this.prisma.verificationRequest.findMany({
      select: {
        id: true,
        companyId: true,
        documentType: true,
        fileName: true,
        note: true,
        adminNote: true,
        status: true,
        createdAt: true,
        reviewedAt: true,
        company: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            city: true,
            verified: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async approveVerificationRequest(
    requestId: string,
    adminNote?: string,
  ) {
    const request =
      await this.prisma.verificationRequest.findUnique({
        where: { id: requestId },
      });

    if (!request) {
      throw new NotFoundException(
        'Doğrulama başvurusu bulunamadı',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated =
        await tx.verificationRequest.update({
          where: { id: requestId },
          data: {
            status: VerificationStatus.APPROVED,
            adminNote: adminNote || null,
            reviewedAt: new Date(),
          },
          include: {
            company: true,
          },
        });

      await tx.company.update({
        where: { id: request.companyId },
        data: {
          verified: true,
        },
      });

      return updated;
    });
  }

  async rejectVerificationRequest(
    requestId: string,
    adminNote?: string,
  ) {
    const request =
      await this.prisma.verificationRequest.findUnique({
        where: { id: requestId },
      });

    if (!request) {
      throw new NotFoundException(
        'Doğrulama başvurusu bulunamadı',
      );
    }

    return this.prisma.verificationRequest.update({
      where: { id: requestId },
      data: {
        status: VerificationStatus.REJECTED,
        adminNote: adminNote || null,
        reviewedAt: new Date(),
      },
      include: {
        company: true,
      },
    });
  }


  async listAllProducts() {
    const products = await this.prisma.product.findMany({
      include: {
        seller: true,
        category: true,
        variants: {
          select: {
            id: true,
            name: true,
            isActive: true,
            stockQuantity: true,
            reservedQuantity: true,
            minStockThreshold: true,
          },
          orderBy: { sortOrder: 'asc' },
        },
        images: {
          orderBy: {
            sortOrder: 'asc',
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return withMarketplaceOrigin(this.prisma, products);
  }

  async deactivateProduct(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return this.prisma.product.update({
      where: { id: productId },
      data: {
        isActive: false,
      },
    });
  }

  async listProductReports() {
    return this.prisma.productReport.findMany({
      where: {
        status: 'OPEN',
      },
      include: {
        product: {
          include: {
            category: true,
          },
        },
        reporter: {
          select: {
            id: true,
            email: true,
            role: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async listPendingProducts() {
    const products = await this.prisma.product.findMany({
      where: {
        isApproved: false,
        marketplaceRejectedAt: null,
      },
      include: {
        seller: true,
        category: true,
        images: {
          orderBy: {
            sortOrder: 'asc',
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return withMarketplaceOrigin(this.prisma, products);
  }

  async approveProduct(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    if (product.archivedAt) {
      throw new NotFoundException(
        'Arşivlenmiş ürün yeniden onaylanamaz',
      );
    }

    if (product.marketplaceRejectedAt) {
      throw new BadRequestException('Reddedilmiş pazaryeri ürünü onaylanamaz');
    }

    if (!product.isApproved) {
      const [withSource] = await withMarketplaceOrigin(this.prisma, [product]);
      if (withSource.marketplaceProvider) {
        return approveMarketplaceProduct(this.prisma, productId, {
          seller: true,
          category: true,
          images: true,
        });
      }
    }

    return this.prisma.product.update({
      where: {
        id: productId,
        archivedAt: null,
        marketplaceRejectedAt: null,
      },
      data: {
        isApproved: true,
      },
      include: {
        seller: true,
        category: true,
        images: true,
      },
    });
  }

  async rejectMarketplaceProduct(productId: string, input: unknown) {
    const reason = typeof input === 'string' ? input.trim() : '';
    if (!reason || reason.length > 1000) {
      throw new BadRequestException('Ret gerekçesi 1 ile 1000 karakter arasında olmalıdır');
    }

    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || product.archivedAt) {
      throw new NotFoundException('Reddedilecek ürün bulunamadı');
    }

    const [withSource] = await withMarketplaceOrigin(this.prisma, [product]);
    if (!withSource.marketplaceProvider) {
      throw new BadRequestException('Bu ret işlemi pazaryeri ürünleri için kullanılabilir');
    }

    return this.prisma.$transaction(async (tx) => {
      const rejectedAt = new Date();
      const result = await tx.product.updateMany({
        where: { id: productId, archivedAt: null, isApproved: false, marketplaceRejectedAt: null },
        data: {
          marketplaceRejectedAt: rejectedAt,
          marketplaceRejectionReason: reason,
          isActive: false,
        },
      });

      if (result.count !== 1) {
        throw new BadRequestException('Bu ürün için artık ret kararı verilemez');
      }

      const recipients = await tx.user.findMany({
        where: { companyId: product.sellerId, role: 'SELLER' },
        select: { id: true },
      });
      if (recipients.length) {
        await tx.notification.createMany({
          data: recipients.map(({ id }) => ({
            userId: id,
            type: 'SYSTEM',
            title: 'Ürününüz reddedildi',
            message: `${product.title}: ${reason}`,
            link: '/seller/products/import',
          })),
        });
      }

      return { id: productId, status: 'REJECTED', rejectionReason: reason };
    });
  }

}