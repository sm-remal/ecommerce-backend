import { prisma } from "../../lib/prisma";
import { NotificationService } from "../notification/notification.service";
import type { DashboardOverview, DashboardQuery } from "./dashboard.interface";
import { getDashboardDays, getDashboardLimit } from "./dashboard.validation";
import { addDays, businessMonthKey, startOfBusinessDay, startOfBusinessMonth } from "../../utility/businessTime";
import { getRevenueSeries, revenueOrderWhere } from "../../utility/salesMetrics";
import { VisitorService } from "../analytics/visitor.service";

// orders = inquiries received (excluding cancelled); revenue = confirmed sales only.
const getOrderRevenue = async (where: { createdAt: { gte: Date } }) => {
    try {
        const [orders, revenue] = await Promise.all([
            prisma.orderRequest.count({ where: { ...where, status: { not: "CANCELLED" } } }),
            prisma.orderRequest.aggregate({
                where: { ...where, ...revenueOrderWhere },
                _sum: { estimatedTotal: true },
            }),
        ]);

        return {
            orders,
            revenue: Number(revenue._sum.estimatedTotal || 0),
        };
    } catch (error) {
        throw error;
    }
};

const getDashboardOverview = async (query: DashboardQuery = {}): Promise<DashboardOverview> => {
    try {
        const limit = getDashboardLimit(query);
        const days = getDashboardDays(query);
        const now = new Date();
        const startOfToday = startOfBusinessDay(now);
        const startOfMonth = startOfBusinessMonth(now);
        const rangeStartDate = addDays(startOfToday, -days);

        const [
            totalProducts,
            totalCategories,
            inStock,
            outOfStock,
            totalOrders,
            pendingOrders,
            totalRevenue,
            revenueOrders,
            completedRevenue,
            pendingReviews,
            todaySales,
            monthlySales,
            inventoryStock,
            lowStockProductsCount,
            comingSoonProducts,
            hiddenProducts,
            productViews,
            publishedProducts,
            draftProducts,
            archivedProducts,
            featuredProducts,
            trendingProducts,
            newArrivalProducts,
            recentOrders,
            lowStockProducts,
            topProducts,
            categories,
            productsInRange,
            revenueByMonth,
            reservedStock,
            visitors,
            notifications,
        ] = await Promise.all([
            prisma.product.count(),
            prisma.category.count(),
            // Stock cards describe the storefront, so only published products.
            prisma.product.count({ where: { status: "PUBLISHED", stockStatus: { in: ["AVAILABLE", "LOW_STOCK"] } } }),
            prisma.product.count({ where: { status: "PUBLISHED", stockStatus: "OUT_OF_STOCK" } }),
            prisma.orderRequest.count(),
            prisma.orderRequest.count({ where: { status: "PENDING" } }),
            prisma.orderRequest.aggregate({ where: revenueOrderWhere, _sum: { estimatedTotal: true } }),
            prisma.orderRequest.count({ where: revenueOrderWhere }),
            prisma.orderRequest.aggregate({
                where: { status: "COMPLETED" },
                _sum: { estimatedTotal: true },
            }),
            prisma.review.count({ where: { status: false } }),
            getOrderRevenue({ createdAt: { gte: startOfToday } }),
            getOrderRevenue({ createdAt: { gte: startOfMonth } }),
            // Product.stock is what the stock cards use; read the total from the
            // same source so the numbers add up.
            prisma.product.aggregate({ where: { status: "PUBLISHED" }, _sum: { stock: true } }),
            prisma.product.count({ where: { status: "PUBLISHED", stockStatus: "LOW_STOCK" } }),
            prisma.product.count({ where: { status: "PUBLISHED", stockStatus: "COMING_SOON" } }),
            prisma.product.count({ where: { status: "PUBLISHED", stockStatus: "HIDDEN" } }),
            prisma.product.aggregate({ _sum: { viewCount: true } }),
            prisma.product.count({ where: { status: "PUBLISHED" } }),
            prisma.product.count({ where: { status: "DRAFT" } }),
            prisma.product.count({ where: { status: "ARCHIVED" } }),
            prisma.product.count({ where: { isFeatured: true } }),
            prisma.product.count({ where: { isTrending: true } }),
            prisma.product.count({ where: { isNewArrival: true } }),
            prisma.orderRequest.findMany({
                select: {
                    id: true,
                    orderNumber: true,
                    customerName: true,
                    phone: true,
                    status: true,
                    estimatedTotal: true,
                    createdAt: true,
                },
                orderBy: { createdAt: "desc" },
                take: limit,
            }),
            prisma.product.findMany({
                where: {
                    OR: [
                        { stockStatus: "LOW_STOCK" },
                        { stockStatus: "OUT_OF_STOCK" },
                    ],
                },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    sku: true,
                    stock: true,
                    lowStockThreshold: true,
                    stockStatus: true,
                },
                orderBy: [
                    { stock: "asc" },
                    { name: "asc" },
                ],
                take: limit,
            }),
            prisma.product.findMany({
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    sku: true,
                    viewCount: true,
                },
                orderBy: { viewCount: "desc" },
                take: limit,
            }),
            prisma.category.findMany({
                select: {
                    id: true,
                    name: true,
                    _count: {
                        select: { products: true },
                    },
                },
                orderBy: { name: "asc" },
            }),
            prisma.product.findMany({
                where: { createdAt: { gte: rangeStartDate } },
                select: { createdAt: true },
                orderBy: { createdAt: "asc" },
            }),
            getRevenueSeries("month", { gte: rangeStartDate }),
            prisma.inventory.aggregate({ _sum: { reservedQuantity: true } }),
            VisitorService.getVisitorCounts(now),
            NotificationService.getNotificationSummary({ limit: 100 }),
        ]);

        const totalRevenueAmount = Number(totalRevenue._sum.estimatedTotal || 0);
        const completedRevenueAmount = Number(completedRevenue._sum.estimatedTotal || 0);
        const monthlyProducts = Array.from(productsInRange.reduce((map, product) => {
            const month = businessMonthKey(product.createdAt);
            map.set(month, (map.get(month) || 0) + 1);
            return map;
        }, new Map<string, number>()).entries()).map(([month, products]) => ({ month, products }));
        const monthlyOrders = revenueByMonth.map((row) => ({ month: row.bucket, orders: row.orders, revenue: row.revenue }));

        return {
            generatedAt: now,
            cards: {
                totalProducts: {
                    label: "Total Products",
                    value: totalProducts,
                    helperText: `${publishedProducts} published`,
                },
                totalCategories: {
                    label: "Categories",
                    value: totalCategories,
                },
                inStock: {
                    label: "In Stock",
                    value: inStock,
                },
                outOfStock: {
                    label: "Out of Stock",
                    value: outOfStock,
                },
                totalOrders: {
                    label: "Total Orders",
                    value: totalOrders,
                    helperText: `${monthlySales.orders} this month`,
                },
                pendingOrders: {
                    label: "Pending Orders",
                    value: pendingOrders,
                },
                totalRevenue: {
                    label: "Total Revenue",
                    value: totalRevenueAmount,
                    helperText: `${completedRevenueAmount} completed`,
                },
                pendingReviews: {
                    label: "Pending Reviews",
                    value: pendingReviews,
                },
                todayVisitors: {
                    label: "Today's Visitors",
                    value: visitors.todayVisitors,
                },
                monthlyVisitors: {
                    label: "Monthly Visitors",
                    value: visitors.monthlyVisitors,
                },
            },
            salesSnapshot: {
                todayOrders: todaySales.orders,
                todayRevenue: todaySales.revenue,
                monthlyOrders: monthlySales.orders,
                monthlyRevenue: monthlySales.revenue,
                completedRevenue: completedRevenueAmount,
                averageOrderValue: revenueOrders ? Math.round((totalRevenueAmount / revenueOrders) * 100) / 100 : 0,
            },
            inventorySnapshot: {
                totalStock: Number(inventoryStock._sum.stock || 0),
                reservedStock: Number(reservedStock._sum.reservedQuantity || 0),
                lowStockProducts: lowStockProductsCount,
                outOfStockProducts: outOfStock,
                comingSoonProducts,
                hiddenProducts,
            },
            productSnapshot: {
                publishedProducts,
                draftProducts,
                archivedProducts,
                featuredProducts,
                trendingProducts,
                newArrivalProducts,
                totalViews: Number(productViews._sum.viewCount || 0),
            },
            recentOrders: recentOrders.map((order) => ({
                id: order.id,
                orderNumber: order.orderNumber,
                customerName: order.customerName,
                phone: order.phone,
                status: order.status,
                estimatedTotal: order.estimatedTotal === null ? null : Number(order.estimatedTotal),
                createdAt: order.createdAt,
            })),
            lowStockProducts,
            topProducts,
            categoryDistribution: categories.map((category) => ({
                categoryId: category.id,
                categoryName: category.name,
                productCount: category._count.products,
            })),
            monthlyProducts,
            monthlyOrders,
            notifications,
        };
    } catch (error) {
        throw error;
    }
};

export const DashboardService = {
    getDashboardOverview,
};
