import { OrderStatus, Role } from '@prisma/client';
import { DashboardService } from './dashboard.service';

it('son 30 günde ödenen siparişleri ve benzersiz alıcı firmaları sayar', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-09T12:00:00Z'));

  try {
    const order = (
      id: string,
      buyerId: string,
      paidAt: string | null,
      status: OrderStatus = OrderStatus.PAID,
    ) => ({
      id,
      buyerId,
      iyzicoPaidAt: paidAt ? new Date(paidAt) : null,
      createdAt: new Date('2026-10-01T12:00:00Z'),
      status,
      totalAmount: '90.25',
      payoutAmount: '0',
      paymentTransactions: [],
    });

    const findMany = jest.fn().mockResolvedValue([
      order('1', 'returning', '2026-11-01T12:00:00Z'),
      { ...order('2', 'returning', '2026-11-09T12:00:00Z'), buyer: { city: 'İstanbul' } },
      { ...order('3', 'new', '2026-12-01T12:00:00Z'), buyer: { city: 'ISTANBUL' } },
      { ...order('4', 'new', '2026-12-02T12:00:00Z'), buyer: { city: 'ISTANBUL' } },
      { ...order('8', 'third', '2026-12-03T12:00:00Z'), buyer: { city: ' istanbul ' } },
      { ...order('9', 'fourth', '2026-12-04T12:00:00Z'), buyer: { city: 'Ankara' } },
      order('5', 'unpaid', null, OrderStatus.PENDING_PAYMENT),
      order('6', 'cancelled', '2026-12-02T12:00:00Z', OrderStatus.CANCELLED),
      order('7', 'outside', '2026-12-09T12:00:00Z'),
    ]);
    const count = jest.fn().mockResolvedValue(0);
    const service = new DashboardService({
      product: { count },
      rFQ: { count },
      quote: { count },
      order: { findMany },
      $queryRaw: jest.fn().mockResolvedValue([{
        periodStart: '2026-11-09',
        periodEnd: '2026-12-08',
        viewed: BigInt(0),
        addedToCart: BigInt(0),
        ordered: BigInt(0),
      }]),
      companyWallet: { findUnique: jest.fn().mockResolvedValue(null) },
    } as never);

    const result = await service.sellerDashboard({ role: Role.SELLER, companyId: 'seller-1' });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { sellerId: 'seller-1' },
    }));
    expect(result.salesAnalytics).toEqual({
      periodStart: '2026-11-09T12:00:00.000Z',
      periodEnd: '2026-12-09T12:00:00.000Z',
      paidOrderCount: 5,
      grossSales: '451.25',
      buyerCount: 4,
      buyerCities: [{ city: 'İstanbul', buyerCount: 3 }],
      newBuyerCount: 3,
      returningBuyerCount: 1,
    });
  } finally {
    jest.useRealTimers();
  }
});
