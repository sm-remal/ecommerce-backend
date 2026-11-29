import crypto from "node:crypto";
import { prisma } from "../../lib/prisma";
import { isStorefrontVisible } from "../product/product.validation";
import { escapeHtml, getAdminNotificationEmail } from "../../utility/adminNotification";
import { sendEmailSafely } from "../../utility/sendEmail";
import { calculateUnitPrice, loadPricingContext, roundMoney } from "../product/product.pricing";
import {
    consumeCouponUse,
    prepareCouponForOrder,
    recalculateCouponDiscount,
    releaseCouponUse,
} from "../coupon/coupon.service";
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

const channelLabels: Record<string, string> = {
    WHATSAPP: "WhatsApp",
    MESSENGER: "Messenger",
    EMAIL_FORM: "Website form",
};

const formatTaka = (value: number | null) => value === null ? "-" : `৳${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

// README: "Admin receives" new inquiries. Without this, orders placed through
// the website sat unnoticed until someone opened the dashboard.
const sendNewOrderEmail = async (order: ReturnType<typeof mapOrder>) => {
    const adminEmail = await getAdminNotificationEmail();
    const channel = channelLabels[order.channel] || order.channel;
    const placedAt = order.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Dhaka" });

    const text = [
        `New order inquiry ${order.orderNumber} (${channel})`,
        "",
        `Customer: ${order.customerName}`,
        `Phone: ${order.phone}`,
        `Email: ${order.email || "Not provided"}`,
        `Address: ${order.address}`,
        `Placed at: ${placedAt} (Dhaka)`,
        "",
        "Items:",
        ...order.items.map((item) => `- ${item.productName} x ${item.quantity} @ ${formatTaka(item.unitPrice)} = ${formatTaka(item.subtotal)}`),
        "",
        ...(order.couponCode ? [
            `Subtotal: ${formatTaka(order.subtotal)}`,
            `Coupon ${order.couponCode}: -${formatTaka(order.discountAmount)}`,
        ] : []),
        `Estimated total: ${formatTaka(order.estimatedTotal)}`,
        ...(order.message ? ["", "Message:", order.message] : []),
    ].join("\n");

    const itemRows = order.items.map((item) => [
        "<tr>",
        `<td>${escapeHtml(item.productName)}</td>`,
        `<td align="right">${item.quantity}</td>`,
        `<td align="right">${escapeHtml(formatTaka(item.unitPrice))}</td>`,
        `<td align="right">${escapeHtml(formatTaka(item.subtotal))}</td>`,
        "</tr>",
    ].join("")).join("");

    const html = [
        `<h2>New order inquiry ${escapeHtml(order.orderNumber)}</h2>`,
        `<p>Received via <strong>${escapeHtml(channel)}</strong> at ${escapeHtml(placedAt)} (Dhaka).</p>`,
        "<table cellpadding=\"6\" border=\"1\" style=\"border-collapse:collapse\">",
        `<tr><td><strong>Customer</strong></td><td>${escapeHtml(order.customerName)}</td></tr>`,
        `<tr><td><strong>Phone</strong></td><td>${escapeHtml(order.phone)}</td></tr>`,
        `<tr><td><strong>Email</strong></td><td>${escapeHtml(order.email || "Not provided")}</td></tr>`,
        `<tr><td><strong>Address</strong></td><td>${escapeHtml(order.address)}</td></tr>`,
        "</table>",
        "<h3>Items</h3>",
        "<table cellpadding=\"6\" border=\"1\" style=\"border-collapse:collapse\">",
        "<tr><th align=\"left\">Product</th><th>Qty</th><th>Unit price</th><th>Subtotal</th></tr>",
        itemRows,
        ...(order.couponCode ? [
            `<tr><td colspan="3" align="right">Subtotal</td><td align="right">${escapeHtml(formatTaka(order.subtotal))}</td></tr>`,
            `<tr><td colspan="3" align="right">Coupon ${escapeHtml(order.couponCode)}</td><td align="right">-${escapeHtml(formatTaka(order.discountAmount))}</td></tr>`,
        ] : []),
        `<tr><td colspan="3" align="right"><strong>Estimated total</strong></td><td align="right"><strong>${escapeHtml(formatTaka(order.estimatedTotal))}</strong></td></tr>`,
        "</table>",
        ...(order.message ? ["<h3>Message</h3>", `<p>${escapeHtml(order.message).replace(/\n/g, "<br>")}</p>`] : []),
    ].join("");

    await sendEmailSafely({
        to: adminEmail,
        subject: `[Perfect Gifts Station] New order ${order.orderNumber} from ${order.customerName}`,
        text,
        html,
        ...(order.email ? { replyTo: order.email } : {}),
    });
};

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

const getOrderCouponState = async (id: string) => {
    const row = await prisma.orderRequest.findUnique({
        where: { id },
        select: { couponId: true, discountAmount: true },
    });

    return {
        couponId: row?.couponId ?? null,
        discountAmount: row?.discountAmount === null || typeof row?.discountAmount === "undefined" ? null : Number(row.discountAmount),
    };
};

// A cancelled order gives its coupon use back; reopening it (CANCELLED →
// PENDING) takes the use again. Reopening is not blocked by the usage limit:
// the coupon was legitimately used by this order in the first place.
const syncCouponUseOnStatusChange = async (
    tx: Parameters<typeof releaseCouponUse>[0],
    couponId: string | null,
    from: OrderStatus,
    to: OrderStatus,
) => {
    if (!couponId || from === to) {
        return;
    }

    if (to === "CANCELLED") {
        await releaseCouponUse(tx, couponId);
    } else if (from === "CANCELLED") {
        await tx.$executeRaw`UPDATE coupons SET usedCount = usedCount + 1 WHERE id = ${couponId}`;
    }
};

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
    if (!isStorefrontVisible(product)) {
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
        // Same pricing as the catalog, incl. parent-category campaigns.
        const { lineage, campaigns } = await loadPricingContext(products, now);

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
                    ?? calculateUnitPrice(product, campaigns, now, lineage),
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

// unitPrice/subtotal/estimatedTotal are DECIMAL(10,2): anything above
// 99,999,999.99 makes MySQL reject the insert, which surfaced as a 500.
const MAX_STORABLE_AMOUNT = 99_999_999.99;

const calculateEstimatedTotal = (items: PreparedOrderItem[]) => {
    const tooLarge = items.find((item) => item.subtotal > MAX_STORABLE_AMOUNT);
    if (tooLarge) {
        throw new AppError(400, `Line total for "${tooLarge.productName}" is too large. Reduce the quantity or price.`);
    }

    const total = roundMoney(items.reduce((sum, item) => sum + item.subtotal, 0));
    if (total > MAX_STORABLE_AMOUNT) {
        throw new AppError(400, "Order total is too large. Split it into smaller orders.");
    }

    return total;
};

const createOrder = async (payload: CreateOrderPayload, context: OrderContext = { isAdmin: false }) => {
    try {
        const items = await prepareOrderItems(payload.items, context);
        const subtotal = calculateEstimatedTotal(items);

        // Coupon: validated against the server-computed subtotal (never a
        // client total), then its use is consumed atomically in the same
        // transaction that creates the order.
        const coupon = payload.couponCode
            ? await prepareCouponForOrder(payload.couponCode, subtotal)
            : undefined;
        const discountAmount = coupon?.discountAmount ?? 0;
        const estimatedTotal = roundMoney(subtotal - discountAmount);

        const createWithOrderNumber = (orderNumber: string) => prisma.$transaction(async (tx) => {
            if (coupon) {
                await consumeCouponUse(tx, coupon.couponId);
            }

            return tx.orderRequest.create({
                data: {
                    orderNumber,
                    customerName: payload.customerName.trim(),
                    phone: payload.phone.trim(),
                    email: payload.email?.trim() || null,
                    address: payload.address.trim(),
                    message: payload.message?.trim() || null,
                    channel: payload.channel,
                    subtotal,
                    discountAmount: coupon ? discountAmount : null,
                    estimatedTotal,
                    ...(coupon ? { couponCode: coupon.couponCode, couponId: coupon.couponId } : {}),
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
        });

        for (let attempt = 1; ; attempt += 1) {
            try {
                const order = mapOrder(await createWithOrderNumber(generateOrderNumber()));

                // Customer inquiries notify the admin. Orders an admin keys in
                // themselves don't. Fire-and-forget: a slow or broken SMTP
                // server must never fail or delay the customer's order.
                if (!context.isAdmin) {
                    void sendNewOrderEmail(order).catch((error) => {
                        console.error(`New order email failed for ${order.orderNumber}`, error);
                    });
                }

                return order;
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

        const couponState = await getOrderCouponState(id);

        // New items → new subtotal; a coupon on the order is re-applied to it.
        let totals: { subtotal: number; discountAmount: number | null; estimatedTotal: number } | undefined;
        if (preparedItems) {
            const subtotal = calculateEstimatedTotal(preparedItems);
            const discountAmount = couponState.couponId
                ? await recalculateCouponDiscount(couponState.couponId, subtotal)
                    ?? Math.min(couponState.discountAmount ?? 0, subtotal) // coupon since deleted: keep its amount
                : couponState.discountAmount === null ? null : Math.min(couponState.discountAmount, subtotal);
            totals = { subtotal, discountAmount, estimatedTotal: roundMoney(subtotal - (discountAmount ?? 0)) };
        }
        const estimatedTotal = totals ? totals.estimatedTotal : payload.estimatedTotal;

        const order = await prisma.$transaction(async (tx) => {
            if (preparedItems) {
                await tx.orderItem.deleteMany({
                    where: { orderRequestId: id },
                });
            }

            if (typeof payload.status !== "undefined") {
                await syncCouponUseOnStatusChange(tx, couponState.couponId, existingOrder.status, payload.status);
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
                    ...(totals ? { subtotal: totals.subtotal, discountAmount: totals.discountAmount } : {}),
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
        const { couponId } = await getOrderCouponState(id);

        const order = await prisma.$transaction(async (tx) => {
            await syncCouponUseOnStatusChange(tx, couponId, existingOrder.status, payload.status);

            return tx.orderRequest.update({
                where: { id },
                data: {
                    status: payload.status,
                    ...(typeof payload.adminNote !== "undefined" ? { adminNote: payload.adminNote?.trim() || null } : {}),
                },
                include: orderInclude,
            });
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
