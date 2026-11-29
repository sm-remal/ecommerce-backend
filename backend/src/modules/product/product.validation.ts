import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { AppError } from "../../utility/AppError";
import slugify from "../../utility/slugify";
import type {
    CreateProductPayload,
    DiscountType,
    ProductImagePayload,
    ProductItem,
    ProductListFilters,
    ProductSortBy,
    ProductSpecification,
    ProductStatus,
    StockStatus,
    UpdateProductPayload,
} from "./product.interface";

export const productInclude: Prisma.ProductInclude = {
    category: {
        select: {
            id: true,
            name: true,
            slug: true,
            image: true,
        },
    },
    brand: {
        select: {
            id: true,
            name: true,
            slug: true,
            logo: true,
        },
    },
    images: {
        orderBy: [
            { isThumbnail: "desc" },
            { sortOrder: "asc" },
        ],
    },
    tags: {
        include: {
            tag: true,
        },
    },
};

type ProductRecord = {
    id: string;
    name: string;
    slug: string;
    sku: string;
    description: string | null;
    shortDescription: string | null;
    categoryId: string;
    brandId: string | null;
    price: unknown;
    salePrice: unknown | null;
    costPrice: unknown | null;
    discountType: string | null;
    discountValue: unknown | null;
    discountStartAt: Date | null;
    discountEndAt: Date | null;
    stock: number;
    lowStockThreshold: number;
    stockStatus: StockStatus;
    status: ProductStatus;
    isFeatured: boolean;
    isTrending: boolean;
    isNewArrival: boolean;
    viewCount: number;
    metaTitle: string | null;
    metaDescription: string | null;
    metaKeywords: string | null;
    createdAt: Date;
    updatedAt: Date;
    category: {
        id: string;
        name: string;
        slug: string;
        image: string | null;
    };
    brand: {
        id: string;
        name: string;
        slug: string;
        logo: string | null;
    } | null;
    images: {
        id: string;
        url: string;
        altText: string | null;
        isThumbnail: boolean;
        sortOrder: number;
    }[];
    tags: {
        tag: {
            id: string;
            name: string;
            slug: string;
        };
    }[];
};

const productStatuses: ProductStatus[] = ["DRAFT", "PUBLISHED", "ARCHIVED"];
const stockStatuses: StockStatus[] = ["AVAILABLE", "LOW_STOCK", "OUT_OF_STOCK", "COMING_SOON", "HIDDEN"];
const discountTypes = ["PERCENTAGE", "FIXED"] as const;
const sortValues: ProductSortBy[] = ["newest", "oldest", "price_low", "price_high", "name_asc", "name_desc"];

export const getQueryValue = (value: unknown) => {
    if (Array.isArray(value)) {
        const firstValue = value[0];
        return typeof firstValue === "string" ? firstValue : undefined;
    }

    return typeof value === "string" ? value : undefined;
};

export const parseProductStatus = (value: unknown): ProductStatus | undefined => {
    const status = getQueryValue(value)?.toUpperCase() as ProductStatus | undefined;
    return status && productStatuses.includes(status) ? status : undefined;
};

export const parseStockStatus = (value: unknown): StockStatus | undefined => {
    const status = getQueryValue(value)?.toUpperCase() as StockStatus | undefined;
    return status && stockStatuses.includes(status) ? status : undefined;
};

export const parseBoolean = (value: unknown): boolean | undefined => {
    const normalized = getQueryValue(value)?.toLowerCase();
    if (normalized === "true") {
        return true;
    }

    if (normalized === "false") {
        return false;
    }

    return undefined;
};

export const parseNumber = (value: unknown): number | undefined => {
    const parsed = Number(getQueryValue(value));
    return Number.isFinite(parsed) ? parsed : undefined;
};

export const parseSortBy = (value: unknown): ProductSortBy | undefined => {
    const sortBy = getQueryValue(value) as ProductSortBy | undefined;
    return sortBy && sortValues.includes(sortBy) ? sortBy : undefined;
};

export const parseDateValue = (value: unknown) => {
    if (value === null || typeof value === "undefined" || value === "") {
        return null;
    }

    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) {
        throw new AppError(400, "Invalid date provided");
    }

    return date;
};

export const calculateStockStatus = (
    stock: number,
    lowStockThreshold: number,
    requestedStatus?: StockStatus,
): StockStatus => {
    // Admin-set states, not derived from quantity.
    if (requestedStatus === "COMING_SOON" || requestedStatus === "HIDDEN") {
        return requestedStatus;
    }

    if (stock <= 0) {
        return "OUT_OF_STOCK";
    }

    if (stock <= lowStockThreshold) {
        return "LOW_STOCK";
    }

    return "AVAILABLE";
};

// What the storefront may show: published AND not admin-hidden. Use these
// everywhere a guest can reach a product (lists, detail, search, related,
// wishlist, reviews, orders) so a HIDDEN product can't leak through any path.
export const STOREFRONT_PRODUCT_WHERE = {
    status: "PUBLISHED",
    stockStatus: { not: "HIDDEN" },
} as const;

export const isStorefrontVisible = (product: { status: string; stockStatus: string }) => (
    product.status === "PUBLISHED" && product.stockStatus !== "HIDDEN"
);

export const buildProductWhereClause = (filters: ProductListFilters) => {
    const where: Record<string, unknown> = {};

    if (filters.storefrontOnly) {
        Object.assign(where, STOREFRONT_PRODUCT_WHERE);
    } else if (filters.status) {
        where.status = filters.status;
    }

    if (filters.categoryId) {
        where.categoryId = filters.categoryId;
    }

    if (filters.brandId) {
        where.brandId = filters.brandId;
    }

    if (filters.stockStatus) {
        // A guest asking for HIDDEN gets nothing (`in: []` matches no row)
        // instead of overriding the storefront's "not HIDDEN" rule.
        where.stockStatus = filters.storefrontOnly && filters.stockStatus === "HIDDEN"
            ? { in: [] }
            : filters.stockStatus;
    }

    if (typeof filters.isFeatured !== "undefined") {
        where.isFeatured = filters.isFeatured;
    }

    if (typeof filters.isTrending !== "undefined") {
        where.isTrending = filters.isTrending;
    }

    if (typeof filters.isNewArrival !== "undefined") {
        where.isNewArrival = filters.isNewArrival;
    }

    if (filters.tag) {
        where.tags = {
            some: {
                tag: {
                    slug: slugify(filters.tag),
                },
            },
        };
    }

    // Safe SQL prefilter only; the exact min/max on finalPrice is applied in
    // rankByEffectivePrice (product.pricing.ts).
    if (typeof filters.minPrice !== "undefined") {
        where.price = { gte: filters.minPrice };
    }

    if (filters.search?.trim()) {
        const search = filters.search.trim();
        where.OR = [
            { name: { contains: search } },
            { slug: { contains: search } },
            { sku: { contains: search } },
            { description: { contains: search } },
            { shortDescription: { contains: search } },
        ];
    }

    return where;
};

export const buildProductOrderBy = (sortBy?: ProductSortBy): Prisma.ProductOrderByWithRelationInput[] => {
    switch (sortBy) {
        case "oldest":
            return [{ createdAt: "asc" }];
        case "price_low":
            return [{ price: "asc" }];
        case "price_high":
            return [{ price: "desc" }];
        case "name_asc":
            return [{ name: "asc" }];
        case "name_desc":
            return [{ name: "desc" }];
        case "newest":
        default:
            return [{ createdAt: "desc" }];
    }
};

export const buildPagination = (filters: ProductListFilters) => {
    const page = Math.max(Number(filters.page || 1), 1);
    const limit = Math.min(Math.max(Number(filters.limit || 10), 1), 100);
    const skip = (page - 1) * limit;

    return { page, limit, skip };
};

export const normalizeProductImages = (images?: ProductImagePayload[]) => {
    if (!Array.isArray(images)) {
        return [];
    }

    const normalized = images
        .map((image, index) => ({
            url: image.url?.trim(),
            altText: image.altText?.trim() || null,
            isThumbnail: Boolean(image.isThumbnail),
            sortOrder: Number.isFinite(image.sortOrder) ? Number(image.sortOrder) : index,
        }))
        .filter((image) => Boolean(image.url));

    // Exactly one thumbnail: the first one marked, or the first image if none.
    const thumbnailIndex = Math.max(normalized.findIndex((image) => image.isThumbnail), 0);

    return normalized.map((image, index) => ({ ...image, isThumbnail: index === thumbnailIndex }));
};

export const normalizeTagNames = (tags?: string[]) => {
    if (!Array.isArray(tags)) {
        return [];
    }

    // Dedupe by slug, not exact text: "Gift" and "gift" map to the same tag
    // slug, and creating both product-tag links used to fail the whole save.
    // Tags that slugify to "" (e.g. only symbols) are dropped.
    const bySlug = new Map<string, string>();
    for (const tag of tags) {
        const name = typeof tag === "string" ? tag.trim() : "";
        const slug = slugify(name);
        if (name && slug && !bySlug.has(slug)) {
            bySlug.set(slug, name);
        }
    }

    return Array.from(bySlug.values());
};

export const mapProduct = (product: any): ProductItem => {
    const images = product.images.map((image: ProductRecord["images"][number]) => ({
        id: image.id,
        url: image.url,
        altText: image.altText,
        isThumbnail: image.isThumbnail,
        sortOrder: image.sortOrder,
    }));

    return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        sku: product.sku,
        description: product.description,
        shortDescription: product.shortDescription,
        specifications: Array.isArray(product.specifications) ? product.specifications : [],
        categoryId: product.categoryId,
        brandId: product.brandId,
        price: Number(product.price),
        salePrice: product.salePrice === null ? null : Number(product.salePrice),
        costPrice: product.costPrice === null ? null : Number(product.costPrice),
        discountType: product.discountType as ProductItem["discountType"],
        discountValue: product.discountValue === null ? null : Number(product.discountValue),
        discountStartAt: product.discountStartAt,
        discountEndAt: product.discountEndAt,
        stock: product.stock,
        lowStockThreshold: product.lowStockThreshold,
        stockStatus: product.stockStatus,
        status: product.status,
        isFeatured: product.isFeatured,
        isTrending: product.isTrending,
        isNewArrival: product.isNewArrival,
        viewCount: product.viewCount,
        metaTitle: product.metaTitle,
        metaDescription: product.metaDescription,
        metaKeywords: product.metaKeywords,
        createdAt: product.createdAt,
        updatedAt: product.updatedAt,
        category: product.category,
        brand: product.brand,
        images,
        thumbnail: images.find((image: ProductRecord["images"][number]) => image.isThumbnail) || images[0] || null,
        tags: product.tags.map(({ tag }: ProductRecord["tags"][number]) => tag),
    };
};

// Public (storefront) shape: never expose the purchase price.
export const toPublicProduct = ({ costPrice: _costPrice, ...product }: ProductItem): Omit<ProductItem, "costPrice"> => product;

export const generateUniqueProductSlug =async (baseValue: string, excludeId?: string) => {
    try {
        const baseSlug = slugify(baseValue);

        if (!baseSlug) {
            throw new AppError(400, "Product name is required");
        }

        let candidate = baseSlug;
        let suffix = 2;

        while (true) {
            const existing = await prisma.product.findUnique({
                where: { slug: candidate },
                select: { id: true },
            });

            if (!existing || existing.id === excludeId) {
                return candidate;
            }

            candidate = `${baseSlug}-${suffix}`;
            suffix += 1;
        }
    } catch (error) {
        throw error;
    }
};

export const ensureProductCategoryExists = async (categoryId: string) => {
    try {
        const category = await prisma.category.findUnique({
            where: { id: categoryId },
            select: { id: true },
        });

        if (!category) {
            throw new AppError(404, "Category not found");
        }
    } catch (error) {
        throw error;
    }
};

export const ensureProductBrandExists = async (brandId?: string | null) => {
    try {
        if (!brandId) {
            return;
        }

        const brand = await prisma.brand.findUnique({
            where: { id: brandId },
            select: { id: true },
        });

        if (!brand) {
            throw new AppError(404, "Brand not found");
        }
    } catch (error) {
        throw error;
    }
};

export const ensureProductSkuIsUnique = async (sku: string, excludeId?: string) => {
    try {
        const existing = await prisma.product.findUnique({
            where: { sku },
            select: { id: true },
        });

        if (existing && existing.id !== excludeId) {
            throw new AppError(409, "Product SKU already exists");
        }
    } catch (error) {
        throw error;
    }
};

export const syncProductImages = async (tx: any, productId: string, images?: CreateProductPayload["images"]) => {
    try {
        if (typeof images === "undefined") {
            return;
        }

        await tx.productImage.deleteMany({
            where: { productId },
        });

        const normalizedImages = normalizeProductImages(images);
        if (normalizedImages.length > 0) {
            await tx.productImage.createMany({
                data: normalizedImages.map((image) => ({
                    productId,
                    ...image,
                })),
            });
        }
    } catch (error) {
        throw error;
    }
};

export const syncProductTags = async (tx: any, productId: string, tags?: string[]) => {
    try {
        if (typeof tags === "undefined") {
            return;
        }

        await tx.productTag.deleteMany({
            where: { productId },
        });

        const tagNames = normalizeTagNames(tags);

        for (const tagName of tagNames) {
            // Existing tags keep their name; editing one product must not
            // rename a tag shared by every other product.
            const tag = await tx.tag.upsert({
                where: { slug: slugify(tagName) },
                update: {},
                create: {
                    name: tagName,
                    slug: slugify(tagName),
                },
            });

            await tx.productTag.create({
                data: {
                    productId,
                    tagId: tag.id,
                },
            });
        }
    } catch (error) {
        throw error;
    }
};

// Up to 50 non-empty { label, value } rows, trimmed, order preserved.
export const normalizeSpecifications = (value: unknown): ProductSpecification[] => {
    if (!Array.isArray(value) || value.length > 50) {
        throw new AppError(400, "specifications must be an array of at most 50 { label, value } items");
    }

    return value.map((row, index) => {
        const label = typeof row?.label === "string" ? row.label.trim() : "";
        const text = typeof row?.value === "string" ? row.value.trim() : "";

        if (!label || !text || label.length > 80 || text.length > 500) {
            throw new AppError(400, `specifications[${index}] needs a label (max 80 chars) and a value (max 500 chars)`);
        }

        return { label, value: text };
    });
};

export const validateProductPayload =(payload: CreateProductPayload | UpdateProductPayload, isUpdate = false) => {
    const name = payload.name?.trim();
    const sku = payload.sku?.trim();
    const price = Number(payload.price);

    if (!isUpdate && !name) {
        throw new AppError(400, "Product name is required");
    }

    if (!isUpdate && !sku) {
        throw new AppError(400, "Product SKU is required");
    }

    if (!isUpdate && !payload.categoryId) {
        throw new AppError(400, "Product category is required");
    }

    // Upper bound keeps prices (and order lines built from them) inside the
    // DECIMAL(10,2) columns instead of failing later with a database error.
    if ((!isUpdate || typeof payload.price !== "undefined") && (!Number.isFinite(price) || price < 0 || price > 1_000_000)) {
        throw new AppError(400, "Valid product price (0 - 1,000,000) is required");
    }

    if (payload.discountType && !discountTypes.includes(payload.discountType)) {
        throw new AppError(400, "Invalid discount type");
    }

    if (typeof payload.specifications !== "undefined" && payload.specifications !== null) {
        normalizeSpecifications(payload.specifications);
    }

    // Stock values feed Product.stock and Inventory.quantity directly, so
    // reject negatives, fractions and non-numbers before they reach the DB.
    for (const field of ["stock", "lowStockThreshold"] as const) {
        const value = payload[field];
        if (typeof value === "undefined") {
            continue;
        }

        const numeric = Number(value);
        if (value === null || !Number.isInteger(numeric) || numeric < 0 || numeric > 1_000_000) {
            throw new AppError(400, `${field} must be a whole number between 0 and 1000000`);
        }
    }

    for (const field of ["salePrice", "costPrice", "discountValue"] as const) {
        const value = payload[field];
        if (value === null || typeof value === "undefined") {
            continue;
        }

        const numeric = Number(value);
        if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1_000_000) {
            throw new AppError(400, `${field} must be a number between 0 and 1,000,000`);
        }
    }
};

type ProductPricingState = {
    price: number;
    salePrice: number | null;
    discountType: DiscountType | null;
    discountValue: number | null;
    discountStartAt: Date | null;
    discountEndAt: Date | null;
};

// Cross-field pricing rules. Must run on the *merged* state (stored row +
// patch) on update; otherwise a PATCH {discountValue:150} on a product whose
// stored type is PERCENTAGE would slip through and make the item free.
export const assertProductPricingRules = (state: ProductPricingState) => {
    if (state.salePrice !== null && state.salePrice >= state.price) {
        throw new AppError(400, "Sale price must be lower than the regular price");
    }

    const hasType = state.discountType !== null;
    const hasValue = state.discountValue !== null && state.discountValue > 0;

    if (hasType !== hasValue) {
        throw new AppError(400, "Discount type and a positive discount value must be set together");
    }

    if (state.discountType === "PERCENTAGE" && state.discountValue !== null && state.discountValue >= 100) {
        throw new AppError(400, "Percentage discount must be less than 100");
    }

    if (state.discountType === "FIXED" && state.discountValue !== null && state.discountValue >= state.price) {
        throw new AppError(400, "Fixed discount must be lower than the product price");
    }

    if (state.discountStartAt && state.discountEndAt && state.discountEndAt <= state.discountStartAt) {
        throw new AppError(400, "Discount end date must be after the start date");
    }
};

const toNullableNumber = (value: unknown) => value === null || typeof value === "undefined" ? null : Number(value);

export const buildProductPricingState = (
    payload: CreateProductPayload | UpdateProductPayload,
    existing?: {
        price: unknown;
        salePrice: unknown;
        discountType: DiscountType | null;
        discountValue: unknown;
        discountStartAt: Date | null;
        discountEndAt: Date | null;
    },
): ProductPricingState => {
    const pick = <K extends keyof ProductPricingState>(key: K, fromPayload: () => ProductPricingState[K], fromExisting: () => ProductPricingState[K]) => (
        typeof payload[key as keyof typeof payload] !== "undefined" || !existing ? fromPayload() : fromExisting()
    );

    return {
        price: pick("price", () => Number(payload.price), () => Number(existing!.price)),
        salePrice: pick("salePrice", () => toNullableNumber(payload.salePrice), () => toNullableNumber(existing!.salePrice)),
        discountType: pick("discountType", () => payload.discountType ?? null, () => existing!.discountType),
        discountValue: pick("discountValue", () => toNullableNumber(payload.discountValue), () => toNullableNumber(existing!.discountValue)),
        discountStartAt: pick("discountStartAt", () => parseDateValue(payload.discountStartAt), () => existing!.discountStartAt),
        discountEndAt: pick("discountEndAt", () => parseDateValue(payload.discountEndAt), () => existing!.discountEndAt),
    };
};
