import crypto from "node:crypto";
import { prisma } from "../../lib/prisma";
import { calculateUnitPrice, loadActiveCampaigns, roundMoney } from "../product/product.pricing";
import { AppError } from "../../utility/AppError";
import { buildPagination, buildPaginationMeta } from "../../utility/pagination";
import { responseMessages } from "../../utility/responseMessages";
import type {
    CreateOrderPayload,
    OrderItemInput,
    OrderListFilters,
    UpdateOrderPayload,
    UpdateOrderStatusPayload,
    OrderStatus,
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

// PGS-<ms timestamp>-<6 random hex>. A check-then-insert can still race, so
// uniqueness is enforced by the DB: createOrder retries on a P2002 collision.
const generateOrderNumber = () => `PGS-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

const isOrderNumberCollision = (error: unknown) => (
    typeof error === "object"
    && error !== null
    && (error as { code?: unknown }).code === "P2002"
    && JSON.stringify((error as { meta?: unknown }).meta ?? "").includes("orderNumber")
);

const maxOrderNumberAttempts = 3;

type OrderContext = {
    // Admins may add manual (non-catalog) lines with their own price, may
    // override a catalog line's price (negotiated custom work) and may order
    // unpublished / out-of-stock products; public customers may not.
    isAdmin: boolean;
    // When editing an existing order: the unit price already agreed per
    // product. Kept as-is so fixing a quantity doesn't silently re-price the
    // order at today's price (an expired campaign would raise the total).
    existingPrices?: Map<string, number>;
};

// Allowed manual workflow. COMPLETED is final; CANCELLED may only be reopened
// back to PENDING (e.g. cancelled by mistake).
const allowedStatusTransitions: Record<OrderStatus, OrderStatus[]> = {
    PENDING: ["CONFIRMED", "CANCELLED"],
    CONFIRMED: ["PROCESSING", "CANCELLED"],
    PROCESSING: ["COMPLETED", "CANCELLED"],
    COMPLETED: [],
    CANCELLED: ["PENDING"],
};

export const assertStatusTransition = (from: OrderStatus, to: OrderStatus) => {
    if (from === to) {
        return;
    }

    if (!allowedStatusTransitions[from].includes(to)) {
        const allowed = allowedStatusTransitions[from];
        throw new AppError(409, allowed.length
            ? `Order cannot move from ${from} to ${to}. Allowed: ${allowed.join(", ")}`
            : `Order is ${from} and can no longer change status`);
    }
};

const lockedForEditing: OrderStatus[] = ["COMPLETED", "CANCELLED"];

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

                // Customers: client-sent unitPrice is always ignored.
                // Admins: explicit price > previously agreed price > current price.
                const adminPrice = context.isAdmin && typeof item.unitPrice === "number" ? item.unitPrice : undefined;
                const unitPrice = roundMoney(
                    adminPrice
                    ?? context.existingPrices?.get(product.id)
                    ?? calculateUnitPrice(product, campaigns, now),
                );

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
        const items = await prepareOrderItems(payload.items, context);
        const estimatedTotal = calculateEstimatedTotal(items);

        const createWithOrderNumber = (orderNumber: string) => prisma.orderRequest.create({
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

        for (let attempt = 1; ; attempt += 1) {
            try {
                return mapOrder(await createWithOrderNumber(generateOrderNumber()));
            } catch (error) {
                if (!isOrderNumberCollision(error) || attempt >= maxOrderNumberAttempts) {
                    throw error;
                }
            }
        }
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
        const existingOrder = await getOrderById(id);

        if (typeof payload.status !== "undefined") {
            assertStatusTransition(existingOrder.status, payload.status);
        }

        if (typeof payload.items !== "undefined" && lockedForEditing.includes(existingOrder.status)) {
            throw new AppError(409, `Items of a ${existingOrder.status} order cannot be changed`);
        }

        if (typeof payload.items !== "undefined" && typeof payload.estimatedTotal !== "undefined") {
            throw new AppError(400, "Send either items (total is recalculated) or estimatedTotal, not both");
        }

        const existingPrices = new Map(
            existingOrder.items.flatMap((item) => item.productId ? [[item.productId, item.unitPrice] as const] : []),
        );

        const preparedItems = typeof payload.items === "undefined"
            ? undefined
            // updateOrder is an admin-only route.
            : await prepareOrderItems(payload.items, { isAdmin: true, existingPrices });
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
        const existingOrder = await getOrderById(id);
        assertStatusTransition(existingOrder.status, payload.status);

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
        const existingOrder = await getOrderById(id);

        // Deleting a real order would erase it (and its items) from sales
        // reports. Only cancelled inquiries (spam, duplicates) may be removed.
        if (existingOrder.status !== "CANCELLED") {
            throw new AppError(409, "Only cancelled orders can be deleted. Cancel the order first.");
        }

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
