import { TURKEY_CITIES } from './turkey-cities';
import { ForbiddenException, Injectable } from '@nestjs/common';

import {
  CompanyStatus,
  Prisma,
  OrderStatus,
  Role,
  ShippingOrderStatus,
} from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';

function cityKey(value: string) {
  return value.trim().toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
}

const citiesByKey = new Map(TURKEY_CITIES.map((city) => [cityKey(city), city]));

const REVENUE_STATUSES: OrderStatus[] = [
  OrderStatus.PAID,
  OrderStatus.PREPARING,
  OrderStatus.SHIPPED,
  OrderStatus.COMPLETED,
];

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  private requireRole(user: any, expectedRole: Role) {
    if (!user || user.role !== expectedRole) {
      throw new ForbiddenException(
        `Bu dashboard yalnızca ${expectedRole} rolüne açıktır`,
      );
    }
  }

  async buyerDashboard(user: any) {
    this.requireRole(user, Role.BUYER);
    if (!user.companyId) throw new ForbiddenException('Firma kimliği zorunludur');

    const companyId = user.companyId;

    const [rfqs, quoteCount, orders, shippingRfqCount, shippingOrders] =
      await Promise.all([
        this.prisma.rFQ.findMany({
          where: { buyerId: companyId },
          select: {
            id: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        }),

        this.prisma.quote.count({
          where: {
            rfq: {
              buyerId: companyId,
            },
          },
        }),

        this.prisma.order.findMany({
          where: { buyerId: companyId },
          select: {
            id: true,
            status: true,
            totalAmount: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        }),

        this.prisma.shippingRFQ.count({
          where: { buyerId: companyId },
        }),

        this.prisma.shippingOrder.findMany({
          where: { buyerId: companyId },
          select: {
            id: true,
            status: true,
            trackingNo: true,

            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

    const totalPurchases = orders
      .filter((order) => REVENUE_STATUSES.includes(order.status))
      .reduce((sum, order) => sum + Number(order.totalAmount), 0);

    return {
      openRfqs: rfqs.filter((rfq) => rfq.status === 'OPEN').length,
      closedRfqs: rfqs.filter((rfq) => rfq.status === 'CLOSED').length,
      totalRfqs: rfqs.length,
      receivedQuotes: quoteCount,

      pendingPaymentOrders: orders.filter(
        (order) => order.status === OrderStatus.PENDING_PAYMENT,
      ).length,

      activeOrders: orders.filter(
        (order) =>
          order.status === OrderStatus.PAID ||
          order.status === OrderStatus.PREPARING ||
          order.status === OrderStatus.SHIPPED,
      ).length,

      completedOrders: orders.filter(
        (order) => order.status === OrderStatus.COMPLETED,
      ).length,

      totalOrders: orders.length,
      totalPurchases,

      shippingRequests: shippingRfqCount,

      activeShippingOrders: shippingOrders.filter(
        (order) => order.status !== ShippingOrderStatus.DELIVERED,
      ).length,

      completedShippingOrders: shippingOrders.filter(
        (order) => order.status === ShippingOrderStatus.DELIVERED,
      ).length,

      recentOrders: orders.slice(0, 5),
      recentShippingOrders: shippingOrders.slice(0, 5),
    };
  }

  async sellerDashboard(user: any) {
    this.requireRole(user, Role.SELLER);
    if (!user.companyId) {
      throw new ForbiddenException('Firma kimliği zorunludur');
    }

    const companyId = user.companyId;

    const [
      activeProducts,
      totalProducts,
      openRfqs,
      sentQuotes,
      orders,
      wallet,
    ] = await Promise.all([
      this.prisma.product.count({
        where: {
          sellerId: companyId,
          isActive: true,
          isApproved: true,
        },
      }),

      this.prisma.product.count({
        where: { sellerId: companyId },
      }),

      this.prisma.rFQ.count({
        where: {
          status: 'OPEN',
          product: {
            sellerId: companyId,
          },
        },
      }),

      this.prisma.quote.count({
        where: { sellerId: companyId },
      }),

      this.prisma.order.findMany({
        where: { sellerId: companyId },
        select: {
          id: true,
          status: true,
          totalAmount: true,
          payoutAmount: true,
          createdAt: true,
          buyerId: true,
          iyzicoPaidAt: true,
          buyer: { select: { city: true } },
          paymentTransactions: {
            select: {
              status: true,
              iyzicoApprovedAt: true,
              iyzicoApprovalPendingAt: true,
              iyzicoRefundPendingAt: true,
              iyzicoRefundedAt: true,
              iyzicoRefundedAmount: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),

      this.prisma.companyWallet.findUnique({
        where: { companyId },
        select: {
          available: true,
          locked: true,
        },
      }),
    ]);

    const revenueOrders = orders.filter((order) =>
      REVENUE_STATUSES.includes(order.status),
    );

    const periodEnd = new Date();
    const periodStart = new Date(periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000);
    const firstPaymentByBuyer = new Map<string, number>();
    const buyersInPeriod = new Set<string>();
    const buyerIdsByCity = new Map<string, Set<string>>();
    let paidOrderCount = 0;
    let grossSalesInPeriod = new Prisma.Decimal(0);

    for (const order of revenueOrders) {
      const paidAt = order.iyzicoPaidAt?.getTime();
      if (paidAt == null || paidAt >= periodEnd.getTime()) continue;

      const firstPayment = firstPaymentByBuyer.get(order.buyerId);
      if (firstPayment == null || paidAt < firstPayment) {
        firstPaymentByBuyer.set(order.buyerId, paidAt);
      }

      if (paidAt >= periodStart.getTime()) {
        paidOrderCount += 1;
        buyersInPeriod.add(order.buyerId);
        const city = citiesByKey.get(cityKey(order.buyer?.city ?? ''));
        if (city) {
          const buyers = buyerIdsByCity.get(city) ?? new Set<string>();
          buyers.add(order.buyerId);
          buyerIdsByCity.set(city, buyers);
        }
        grossSalesInPeriod = grossSalesInPeriod.plus(order.totalAmount);
      }
    }

    const newBuyerCount = [...buyersInPeriod].filter(
      (buyerId) => (firstPaymentByBuyer.get(buyerId) ?? 0) >= periodStart.getTime(),
    ).length;

    const [funnel] = await this.prisma.$queryRaw<Array<{
      periodStart: string;
      periodEnd: string;
      viewed: bigint;
      addedToCart: bigint;
      ordered: bigint;
    }>>`
      WITH bounds AS (
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Istanbul')::date AS end_day
      ),
      views AS (
        SELECT e."productId", e."buyerId", MIN(e.day) AS first_view
        FROM "ProductEngagement" e
        JOIN "Product" p ON p.id = e."productId"
        CROSS JOIN bounds b
        WHERE p."sellerId" = ${companyId}
          AND e.kind = 'VIEW'
          AND e.day >= b.end_day - 30 AND e.day < b.end_day
        GROUP BY e."productId", e."buyerId"
      ),
      carts AS (
        SELECT v."productId", v."buyerId", MIN(e.day) AS first_cart
        FROM views v
        JOIN "ProductEngagement" e
          ON e."productId" = v."productId" AND e."buyerId" = v."buyerId"
        CROSS JOIN bounds b
        WHERE e.kind = 'ADD_TO_CART'
          AND e.day >= v.first_view AND e.day < b.end_day
        GROUP BY v."productId", v."buyerId"
      )
      SELECT
        (b.end_day - 30)::text AS "periodStart",
        (b.end_day - 1)::text AS "periodEnd",
        (SELECT COUNT(*) FROM views) AS viewed,
        (SELECT COUNT(*) FROM carts) AS "addedToCart",
        (
          SELECT COUNT(*)
          FROM carts c
          WHERE EXISTS (
            SELECT 1
            FROM "Order" o
            WHERE o."sellerId" = ${companyId}
              AND o."productId" = c."productId"
              AND o."buyerId" = c."buyerId"
              AND o.status IN ('PAID', 'PREPARING', 'SHIPPED', 'COMPLETED')
              AND o."iyzicoPaidAt" >=
                (c.first_cart::timestamp AT TIME ZONE 'Europe/Istanbul' AT TIME ZONE 'UTC')
              AND o."iyzicoPaidAt" <
                (b.end_day::timestamp AT TIME ZONE 'Europe/Istanbul' AT TIME ZONE 'UTC')
          )
        ) AS ordered
      FROM bounds b
    `;

    const grossSales = revenueOrders.reduce(
      (sum, order) => sum + Number(order.totalAmount),
      0,
    );

    const totalPayout = revenueOrders.reduce(
      (sum, order) => sum + Number(order.payoutAmount),
      0,
    );

    let pendingIyzicoPayout = new Prisma.Decimal(0);
    let approvedIyzicoPayout = new Prisma.Decimal(0);

    for (const order of revenueOrders) {
      const transactions = order.paymentTransactions ?? [];

      if (transactions.length !== 1) continue;

      const payment = transactions[0];

      if (
        payment.status !== 'SUCCESS' ||
        payment.iyzicoRefundPendingAt ||
        payment.iyzicoRefundedAt ||
        new Prisma.Decimal(payment.iyzicoRefundedAmount ?? 0).gt(0)
      ) {
        continue;
      }

      const amount = new Prisma.Decimal(order.payoutAmount);

      if (!amount.isFinite() || amount.lt(0)) continue;

      if (payment.iyzicoApprovedAt && !payment.iyzicoApprovalPendingAt) {
        approvedIyzicoPayout = approvedIyzicoPayout.plus(amount);
      } else if (!payment.iyzicoApprovedAt) {
        pendingIyzicoPayout = pendingIyzicoPayout.plus(amount);
      }
    }

    return {
      activeProducts,
      totalProducts,
      openRfqs,
      sentQuotes,

      activeOrders: orders.filter(
        (order) =>
          order.status === OrderStatus.PAID ||
          order.status === OrderStatus.PREPARING ||
          order.status === OrderStatus.SHIPPED,
      ).length,

      completedOrders: orders.filter(
        (order) => order.status === OrderStatus.COMPLETED,
      ).length,

      totalOrders: orders.length,
      grossSales,
      totalPayout,
      salesFunnel: {
        periodStart: funnel.periodStart,
        periodEnd: funnel.periodEnd,
        viewed: Number(funnel.viewed),
        addedToCart: Number(funnel.addedToCart),
        ordered: Number(funnel.ordered),
      },
      salesAnalytics: {
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        paidOrderCount,
        grossSales: grossSalesInPeriod.toFixed(2),
        buyerCount: buyersInPeriod.size,
        buyerCities: [...buyerIdsByCity]
          .map(([city, buyers]) => ({ city, buyerCount: buyers.size }))
          .filter(({ buyerCount }) => buyerCount >= 3)
          .sort((a, b) => b.buyerCount - a.buyerCount || a.city.localeCompare(b.city, 'tr')),
        newBuyerCount,
        returningBuyerCount: buyersInPeriod.size - newBuyerCount,
      },
      pendingIyzicoPayout: pendingIyzicoPayout.toFixed(2),
      approvedIyzicoPayout: approvedIyzicoPayout.toFixed(2),

      walletAvailable: Number(wallet?.available || 0),
      walletLocked: Number(wallet?.locked || 0),

      recentOrders: orders.slice(0, 5).map((order) => ({
        id: order.id,
        status: order.status,
        totalAmount: order.totalAmount,
        payoutAmount: order.payoutAmount,
        createdAt: order.createdAt,
      })),
    };
  }

  async logisticsDashboard(user: any) {
    this.requireRole(user, Role.LOGISTICS);
    if (!user.companyId) throw new ForbiddenException('Firma kimliği zorunludur');

    const companyId = user.companyId;

    const [openShippingRfqs, quotes, shippingOrders] = await Promise.all([
      this.prisma.shippingRFQ.count({
        where: { status: 'OPEN' },
      }),

      this.prisma.shippingQuote.findMany({
        where: { companyId },
        select: {
          id: true,
          status: true,
          price: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),

      this.prisma.shippingOrder.findMany({
        where: { logisticsId: companyId },
        select: {
          id: true,
          status: true,
          trackingNo: true,

          createdAt: true,
          shippingQuote: {
            select: {
              price: true,
            },
          },
          shippingRfq: {
            select: {
              fromAddress: true,
              toAddress: true,
            },
          },
          order: {
            select: {
              rfq: {
                select: {
                  product: {
                    select: {
                      title: true,
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const grossTransportAmount = shippingOrders.reduce(
      (sum, order) => sum + Number(order.shippingQuote?.price || 0),
      0,
    );

    return {
      openShippingRfqs,
      submittedQuotes: quotes.length,
      acceptedQuotes: quotes.filter((quote) => quote.status === 'ACCEPTED')
        .length,

      pendingPickup: shippingOrders.filter(
        (order) => order.status === ShippingOrderStatus.PENDING_PICKUP,
      ).length,

      pickedUp: shippingOrders.filter(
        (order) => order.status === ShippingOrderStatus.PICKED_UP,
      ).length,

      inTransit: shippingOrders.filter(
        (order) => order.status === ShippingOrderStatus.IN_TRANSIT,
      ).length,

      activeShippingOrders: shippingOrders.filter(
        (order) => order.status !== ShippingOrderStatus.DELIVERED,
      ).length,

      completedShippingOrders: shippingOrders.filter(
        (order) => order.status === ShippingOrderStatus.DELIVERED,
      ).length,

      totalShippingOrders: shippingOrders.length,
      grossTransportAmount,

      recentShippingOrders: shippingOrders.slice(0, 5),
    };
  }

  async adminDashboard(user: any) {
    this.requireRole(user, Role.ADMIN);

    const [
      totalUsers,
      totalCompanies,
      approvedCompanies,
      pendingCompanies,
      blockedCompanies,
      totalProducts,
      activeProducts,
      inactiveProducts,
      totalOrders,
      completedOrders,
      pendingOrders,
      disputes,
      totalRfqs,
      openRfqs,
      quotes,
      openShippingRfqs,
      totalShippingOrders,
      completedShippingOrders,
      orders,
    ] = await Promise.all([
      this.prisma.user.count(),

      this.prisma.company.count(),

      this.prisma.company.count({
        where: { status: CompanyStatus.APPROVED },
      }),

      this.prisma.company.count({
        where: { status: CompanyStatus.PENDING },
      }),

      this.prisma.company.count({
        where: { status: CompanyStatus.BLOCKED },
      }),

      this.prisma.product.count(),

      this.prisma.product.count({
        where: {
          isActive: true,
          isApproved: true,
        },
      }),

      this.prisma.product.count({
        where: {
          OR: [{ isActive: false }, { isApproved: false }],
        },
      }),

      this.prisma.order.count(),

      this.prisma.order.count({
        where: { status: OrderStatus.COMPLETED },
      }),

      this.prisma.order.count({
        where: { status: OrderStatus.PENDING_PAYMENT },
      }),

      this.prisma.dispute.count(),

      this.prisma.rFQ.count(),

      this.prisma.rFQ.count({
        where: { status: 'OPEN' },
      }),

      this.prisma.quote.count(),

      this.prisma.shippingRFQ.count({
        where: { status: 'OPEN' },
      }),

      this.prisma.shippingOrder.count(),

      this.prisma.shippingOrder.count({
        where: { status: ShippingOrderStatus.DELIVERED },
      }),

      this.prisma.order.findMany({
        select: {
          totalAmount: true,
          commissionAmount: true,
          status: true,
        },
      }),
    ]);

    const revenueOrders = orders.filter((order) =>
      REVENUE_STATUSES.includes(order.status),
    );

    const gmv = revenueOrders.reduce(
      (sum, order) => sum + Number(order.totalAmount),
      0,
    );

    const commission = revenueOrders.reduce(
      (sum, order) => sum + Number(order.commissionAmount),
      0,
    );

    return {
      totalUsers,
      totalCompanies,
      approvedCompanies,
      pendingCompanies,
      blockedCompanies,

      totalProducts,
      approvedProducts: activeProducts,
      pendingProducts: inactiveProducts,

      totalOrders,
      completedOrders,
      pendingOrders,

      disputes,
      totalRfqs,
      openRfqs,
      quotes,

      openShippingRfqs,
      totalShippingOrders,
      completedShippingOrders,

      gmv,
      commission,
    };
  }
}
