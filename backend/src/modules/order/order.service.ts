import { prisma } from "../../lib/prisma";
import { AppError } from "../../utility/AppError";
import { buildPagination, buildPaginationMeta } from "../../utility/pagination";
import { responseMessages } from "../../utility/responseMessages";
import type {
    CreateOrderPayload,
    OrderItemInput,
    OrderListFilters,
    UpdateOrderPayload,
    UpdateOrderStatusPayload,
} from "./order.interface";
import {
    buildOrderWhereClause,
    mapOrder,
    orderInclude,
} from "./order.validation";

type PreparedOrderItem = {
    productId: string | null;
    productName: string;
    unitPrice: number;
    quantity: number;
    subtotal: number;
};

const generateOrderNumber = () => `PGS-${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;

const getUniqueOrderNumber = async () => {
    try {
        while (true) {
            const orderNumber = generateOrderNumber();
            const existingOrder = await prisma.orderRequest.findUnique({
                where: { orderNumber },
                select: { id: true },
            });

            if (!existingOrder) {
                return orderNumber;
            }
        }
    } catch (error) {
        throw error;
    }
};

type OrderContext = {
    // Admins may add manual (non-catalog) lines with their own price and may
    // order unpublished / out-of-stock products; public customers may not.
    isAdmin: boolean;
};

type DiscountRule = {
    type: "PERCENTAGE" | "FIXED";
    value: number;
};

const roundMoney = (value: number) => Math.round(value * 100) / 100;

// Returns undefined when the rule would make the item free or negative (e.g. a
// category-wide FIXED 500 campaign hitting a 300 product). Such a rule is a
// misconfiguration for that product, so it is skipped instead of giving the
// item away.
const applyDiscount = (price: number, rule: DiscountRule) => {
    const discounted = rule.type === "PERCENTAGE"
        ? price - (price * rule.value) / 100
        : price - rule.value;

    if (!(discounted > 0)) {
        console.warn(`Skipping ${rule.type} ${rule.value} discount: it would price an item at ${discounted}`);
        return undefined;
    }

    return discounted;
};

const isWithinWindow = (now: Date, start: Date | null, end: Date | null) => (
    (!start || start <= now) && (!end || end >= now)
);

const orderProductSelect = {
    id: true,
    name: true,
    categoryId: true,
    price: true,
    salePrice: true,
    discountType: true,
    discountValue: true,
    discountStartAt: true,
    discountEndAt: true,
    stock: true,
    stockStatus: true,
    status: true,
} as const;

type OrderProduct = Awaited<ReturnType<typeof loadOrderProducts>>[number];

const loadOrderProducts = (productIds: string[]) => prisma.product.findMany({
    where: { id: { in: productIds } },
    select: orderProductSelect,
});

// Active campaign discounts (Discount table) that target any of these
// products directly or through their category.
const loadActiveCampaigns = (productIds: string[], categoryIds: string[], now: Date) => prisma.discount.findMany({
    where: {
        status: true,
        startDate: { lte: now },
        endDate: { gte: now },
        OR: [
            { products: { some: { productId: { in: productIds } } } },
            { categories: { some: { categoryId: { in: categoryIds } } } },
        ],
    },
    select: {
        type: true,
        value: true,
        products: { select: { productId: true } },
        categories: { select: { categoryId: true } },
    },
});

type ActiveCampaign = Awaited<ReturnType<typeof loadActiveCampaigns>>[number];

// The customer gets the single best price among: list price, sale price, the
// product's own scheduled discount, and any active campaign. Discounts do not
// stack, so the total can never fall below what the admin configured.
const calculateUnitPrice = (product: OrderProduct, campaigns: ActiveCampaign[], now: Date) => {
    const listPrice = Number(product.price);
    const candidates: (number | undefined)[] = [listPrice];

    if (product.salePrice !== null) {
        const salePrice = Number(product.salePrice);
        if (salePrice > 0 && salePrice < listPrice) {
            candidates.push(salePrice);
        }
    }

    if (
        product.discountType
        && product.discountValue !== null
        && Number(product.discountValue) > 0
        && isWithinWindow(now, product.discountStartAt, product.discountEndAt)
    ) {
        candidates.push(applyDiscount(listPrice, {
            type: product.discountType,
            value: Number(product.discountValue),
        }));
    }

    for (const campaign of campaigns) {
        const targetsProduct = campaign.products.some(({ productId }) => productId === product.id)
            || campaign.categories.some(({ categoryId }) => categoryId === product.categoryId);

        if (targetsProduct) {
            candidates.push(applyDiscount(listPrice, {
                type: campaign.type,
                value: Number(campaign.value),
            }));
        }
    }

    return roundMoney(Math.min(...candidates.filter((price): price is number => typeof price === "number")));
};

const assertOrderableByCustomer = (product: OrderProduct, quantity: number) => {
    if (product.status !== "PUBLISHED") {
        // Same message as a missing product: don't reveal drafts exist.
        throw new AppError(404, "One or more ordered products were not found");
    }

    if (product.stockStatus === "COMING_SOON") {
        throw new AppError(400, `${product.name} is not available for order yet`);
    }

    if (quantity > product.stock) {
        throw new AppError(400, product.stock > 0
            ? `Only ${product.stock} item(s) of ${product.name} available`
            : `${product.name} is out of stock`);
    }
};

const prepareOrderItems = async (items: OrderItemInput[], context: OrderContext): Promise<PreparedOrderItem[]> => {
    try {
        const now = new Date();
        const productIds = Array.from(new Set(items.flatMap((item) => item.productId ? [item.productId] : [])));
        const products = productIds.length ? await loadOrderProducts(productIds) : [];
        const productById = new Map(products.map((product) => [product.id, product]));
        const categoryIds = Array.from(new Set(products.map((product) => product.categoryId)));
        const campaigns = products.length ? await loadActiveCampaigns(productIds, categoryIds, now) : [];

        // Stock is checked against the total quantity per product, so the same
        // product split across several lines can't exceed what's available.
        const requestedQuantity = new Map<string, number>();
        for (const item of items) {
            if (item.productId) {
                requestedQuantity.set(item.productId, (requestedQuantity.get(item.productId) || 0) + (item.quantity || 1));
            }
        }

        const preparedItems: PreparedOrderItem[] = [];

        for (const item of items) {
            const quantity = item.quantity || 1;

            if (item.productId) {
                const product = productById.get(item.productId);

                if (!product) {
                    throw new AppError(404, "One or more ordered products were not found");
                }

                if (!context.isAdmin) {
                    assertOrderableByCustomer(product, requestedQuantity.get(product.id) || quantity);
                }

                // Client-sent unitPrice is ignored for catalog products.
                const unitPrice = calculateUnitPrice(product, campaigns, now);

                preparedItems.push({
                    productId: product.id,
                    productName: product.name,
                    unitPrice,
                    quantity,
                    subtotal: roundMoney(unitPrice * quantity),
                });

                continue;
            }

            if (!context.isAdmin) {
                throw new AppError(400, "Each order item must reference a product");
            }

            const unitPrice = Number(item.unitPrice);
            if (!item.productName || !Number.isFinite(unitPrice)) {
                throw new AppError(400, "Manual order item requires product name and unit price");
            }

            preparedItems.push({
                productId: null,
                productName: item.productName,
                unitPrice,
                quantity,
                subtotal: roundMoney(unitPrice * quantity),
            });
        }

        return preparedItems;
    } catch (error) {
        throw error;
    }
};

const calculateEstimatedTotal = (items: PreparedOrderItem[]) => roundMoney(items.reduce((total, item) => total + item.subtotal, 0));

const createOrder = async (payload: CreateOrderPayload, context: OrderContext = { isAdmin: false }) => {
    try {
        const orderNumber = await getUniqueOrderNumber();
        const items = await prepareOrderItems(payload.items, context);
        const estimatedTotal = calculateEstimatedTotal(items);

        const order = await prisma.orderRequest.create({
            data: {
                orderNumber,
                customerName: payload.customerName.trim(),
                phone: payload.phone.trim(),
                email: payload.email?.trim() || null,
                address: payload.address.trim(),
                message: payload.message?.trim() || null,
                channel: payload.channel,
                estimatedTotal,
                items: {
                    create: items.map((item) => ({
                        productId: item.productId,
                        productName: item.productName,
                        unitPrice: item.unitPrice,
                        quantity: item.quantity,
                        subtotal: item.subtotal,
                    })),
                },
            },
            include: orderInclude,
        });

        return mapOrder(order);
    } catch (error) {
        throw error;
    }
};

const getOrders = async (filters: OrderListFilters = {}) => {
    try {
        const where = buildOrderWhereClause(filters);
        const { page, limit, skip } = buildPagination(filters);
        const [orders, total] = await Promise.all([
            prisma.orderRequest.findMany({
                where,
                orderBy: [
                    { createdAt: "desc" },
                ],
                skip,
                take: limit,
                include: orderInclude,
            }),
            prisma.orderRequest.count({ where }),
        ]);

        return {
            items: orders.map((order) => mapOrder(order)),
            total,
            meta: buildPaginationMeta(total, page, limit),
        };
    } catch (error) {
        throw error;
    }
};

const getOrderById = async (id: string) => {
    try {
        const order = await prisma.orderRequest.findUnique({
            where: { id },
            include: orderInclude,
        });

        if (!order) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        return mapOrder(order);
    } catch (error) {
        throw error;
    }
};

const getOrderByNumber = async (orderNumber: string) => {
    try {
        const order = await prisma.orderRequest.findUnique({
            where: { orderNumber },
            include: orderInclude,
        });

        if (!order) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        return mapOrder(order);
    } catch (error) {
        throw error;
    }
};

const updateOrder = async (id: string, payload: UpdateOrderPayload) => {
    try {
        await getOrderById(id);

        const preparedItems = typeof payload.items === "undefined"
            ? undefined
            // updateOrder is an admin-only route.
            : await prepareOrderItems(payload.items, { isAdmin: true });
        const estimatedTotal = preparedItems
            ? calculateEstimatedTotal(preparedItems)
            : payload.estimatedTotal;

        const order = await prisma.$transaction(async (tx) => {
            if (preparedItems) {
                await tx.orderItem.deleteMany({
                    where: { orderRequestId: id },
                });
            }

            return tx.orderRequest.update({
                where: { id },
                data: {
                    ...(typeof payload.customerName !== "undefined" ? { customerName: payload.customerName.trim() } : {}),
                    ...(typeof payload.phone !== "undefined" ? { phone: payload.phone.trim() } : {}),
                    ...(typeof payload.email !== "undefined" ? { email: payload.email?.trim() || null } : {}),
                    ...(typeof payload.address !== "undefined" ? { address: payload.address.trim() } : {}),
                    ...(typeof payload.message !== "undefined" ? { message: payload.message?.trim() || null } : {}),
                    ...(typeof payload.channel !== "undefined" ? { channel: payload.channel } : {}),
                    ...(typeof payload.status !== "undefined" ? { status: payload.status } : {}),
                    ...(typeof payload.adminNote !== "undefined" ? { adminNote: payload.adminNote?.trim() || null } : {}),
                    ...(typeof estimatedTotal !== "undefined" ? { estimatedTotal } : {}),
                    ...(preparedItems ? {
                        items: {
                            create: preparedItems.map((item) => ({
                                productId: item.productId,
                                productName: item.productName,
                                unitPrice: item.unitPrice,
                                quantity: item.quantity,
                                subtotal: item.subtotal,
                            })),
                        },
                    } : {}),
                },
                include: orderInclude,
            });
        });

        return mapOrder(order);
    } catch (error) {
        throw error;
    }
};

const updateOrderStatus = async (id: string, payload: UpdateOrderStatusPayload) => {
    try {
        await getOrderById(id);

        const order = await prisma.orderRequest.update({
            where: { id },
            data: {
                status: payload.status,
                ...(typeof payload.adminNote !== "undefined" ? { adminNote: payload.adminNote?.trim() || null } : {}),
            },
            include: orderInclude,
        });

        return mapOrder(order);
    } catch (error) {
        throw error;
    }
};

const deleteOrder = async (id: string) => {
    try {
        await getOrderById(id);

        const deletedOrder = await prisma.orderRequest.delete({
            where: { id },
        });

        return {
            id: deletedOrder.id,
            orderNumber: deletedOrder.orderNumber,
        };
    } catch (error) {
        throw error;
    }
};

export const OrderService = {
    createOrder,
    getOrders,
    getOrderById,
    getOrderByNumber,
    updateOrder,
    updateOrderStatus,
    deleteOrder,
};
