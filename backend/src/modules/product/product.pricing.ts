import { prisma } from "../../lib/prisma";

// Single source of truth for "what does this product cost right now". Used by
// the catalog (finalPrice shown on the storefront) and by order creation, so
// the price a customer sees is exactly the price their inquiry is saved with.

type DiscountRule = {
    type: "PERCENTAGE" | "FIXED";
    value: number;
};

export type PricedProductInput = {
    id: string;
    categoryId: string;
    price: unknown;
    salePrice: unknown | null;
    discountType: "PERCENTAGE" | "FIXED" | null;
    discountValue: unknown | null;
    discountStartAt: Date | string | null;
    discountEndAt: Date | string | null;
};

// Round half-up to 2 decimals. Going through a scaled string avoids float
// artefacts: Math.round(1.005 * 100) gives 100 (1.00) because 1.005 is stored
// as 1.00499999…; Number("1.005e2") is exactly 100.5 → 101 (1.01).
export const roundMoney = (value: number) => {
    const rounded = Math.round(Number(`${value}e2`));
    return Number.isFinite(rounded) ? Number(`${rounded}e-2`) : Math.round(value * 100) / 100;
};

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

const toDate = (value: Date | string | null) => value === null ? null : new Date(value);

const isWithinWindow = (now: Date, start: Date | null, end: Date | null) => (
    (!start || start <= now) && (!end || end >= now)
);

// Active campaign discounts (Discount table) that target any of these
// products directly or through their category.
export const loadActiveCampaigns = (productIds: string[], categoryIds: string[], now: Date) => prisma.discount.findMany({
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

export type ActiveCampaign = Awaited<ReturnType<typeof loadActiveCampaigns>>[number];

// The customer gets the single best price among: list price, sale price, the
// product's own scheduled discount, and any active campaign. Discounts do not
// stack, so the total can never fall below what the admin configured.
export const calculateUnitPrice = (product: PricedProductInput, campaigns: ActiveCampaign[], now: Date) => {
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
        && isWithinWindow(now, toDate(product.discountStartAt), toDate(product.discountEndAt))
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

export type PriceInfo = {
    finalPrice: number;
    hasActiveDiscount: boolean;
    discountPercent: number;
};

export type EffectivePriceQuery = {
    minPrice?: number;
    maxPrice?: number;
    sortBy?: string;
    skip: number;
    limit: number;
};

const priceSorts = new Set(["discount", "price_low", "price_high"]);

// Price filters and price/discount sorts must use the price the customer
// actually pays (finalPrice), which SQL can't compute (dated discounts,
// category campaigns). Callers prefilter in SQL with `price >= minPrice`
// (finalPrice ≤ price, so that's safe), and this ranks the remaining
// lightweight rows in memory and returns one page of ids.
export const needsEffectivePriceQuery = (query: Pick<EffectivePriceQuery, "minPrice" | "maxPrice" | "sortBy">) => (
    typeof query.minPrice !== "undefined"
    || typeof query.maxPrice !== "undefined"
    || (typeof query.sortBy !== "undefined" && priceSorts.has(query.sortBy))
);

export const rankByEffectivePrice = async (where: object, query: EffectivePriceQuery) => {
    const rows = await prisma.product.findMany({
        where,
        select: {
            id: true,
            name: true,
            categoryId: true,
            price: true,
            salePrice: true,
            discountType: true,
            discountValue: true,
            discountStartAt: true,
            discountEndAt: true,
            createdAt: true,
        },
    });

    const priced = (await attachFinalPrices(rows)).filter((row) => (
        (typeof query.minPrice === "undefined" || row.finalPrice >= query.minPrice)
        && (typeof query.maxPrice === "undefined" || row.finalPrice <= query.maxPrice)
    ));

    const byNewest = (a: { createdAt: Date }, b: { createdAt: Date }) => b.createdAt.getTime() - a.createdAt.getTime();
    const comparators: Record<string, (a: typeof priced[number], b: typeof priced[number]) => number> = {
        discount: (a, b) => b.discountPercent - a.discountPercent || byNewest(a, b),
        price_low: (a, b) => a.finalPrice - b.finalPrice || byNewest(a, b),
        price_high: (a, b) => b.finalPrice - a.finalPrice || byNewest(a, b),
        oldest: (a, b) => -byNewest(a, b),
        name_asc: (a, b) => a.name.localeCompare(b.name),
        name_desc: (a, b) => b.name.localeCompare(a.name),
    };
    priced.sort(comparators[query.sortBy ?? ""] ?? byNewest);

    return {
        total: priced.length,
        pageIds: priced.slice(query.skip, query.skip + query.limit).map((row) => row.id),
    };
};

// Load full rows for a page of ids, preserving the ranked order.
export const orderByIds = <T extends { id: string }>(ids: string[], rows: T[]) => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
    });
};

export const attachFinalPrice = async <T extends PricedProductInput>(product: T): Promise<T & PriceInfo> => {
    const [priced] = await attachFinalPrices([product]);
    return priced!;
};

// Adds finalPrice / hasActiveDiscount / discountPercent to catalog products,
// loading the active campaigns for the whole page in one query.
export const attachFinalPrices = async <T extends PricedProductInput>(products: T[]): Promise<Array<T & PriceInfo>> => {
    if (!products.length) {
        return [];
    }

    const now = new Date();
    const campaigns = await loadActiveCampaigns(
        products.map((product) => product.id),
        Array.from(new Set(products.map((product) => product.categoryId))),
        now,
    );

    return products.map((product) => {
        const listPrice = Number(product.price);
        const finalPrice = calculateUnitPrice(product, campaigns, now);

        return {
            ...product,
            finalPrice,
            hasActiveDiscount: finalPrice < listPrice,
            discountPercent: listPrice > 0 ? Math.round(((listPrice - finalPrice) / listPrice) * 100) : 0,
        };
    });
};
