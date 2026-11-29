import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../utility/AppError";
import { needsEffectivePriceQuery, orderByIds, rankByEffectivePrice } from "./product.pricing";
import { nextSlugSource, recordSlugChange, resolveSlugRedirect } from "../../utility/slugRedirect";
import {
    assertProductPricingRules,
    buildPagination,
    buildProductOrderBy,
    buildProductPricingState,
    buildProductWhereClause,
    calculateStockStatus,
    ensureProductBrandExists,
    ensureProductCategoryExists,
    ensureProductSkuIsUnique,
    generateUniqueProductSlug,
    mapProduct,
    normalizeSpecifications,
    parseDateValue,
    productInclude,
    STOREFRONT_PRODUCT_WHERE,
    syncProductImages,
    syncProductTags,
    validateProductPayload,
} from "./product.validation";
import { responseMessages } from "../../utility/responseMessages";
import type {
    CreateProductPayload,
    ProductListFilters,
    ProductListResponse,
    UpdateProductPayload,
} from "./product.interface";

const getProductWithRelations = async (id: string) => {
    try {
        const product = await prisma.product.findUnique({
            where: { id },
            include: productInclude,
        });

        if (!product) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        return mapProduct(product);
    } catch (error) {
        throw error;
    }
};

const createProduct = async (payload: CreateProductPayload, userId?: string) => {
    try {
        validateProductPayload(payload);
        assertProductPricingRules(buildProductPricingState(payload));

        const name = payload.name.trim();
        const sku = payload.sku.trim();
        const stock = typeof payload.stock !== "undefined" ? Number(payload.stock) : 0;
        const lowStockThreshold = typeof payload.lowStockThreshold !== "undefined" ? Number(payload.lowStockThreshold) : 3;
        const stockStatus = calculateStockStatus(stock, lowStockThreshold, payload.stockStatus);
        const slug = await generateUniqueProductSlug(payload.slug?.trim() || name);

        await ensureProductCategoryExists(payload.categoryId);
        await ensureProductBrandExists(payload.brandId);
        await ensureProductSkuIsUnique(sku);

        const product = await prisma.$transaction(async (tx) => {
            const createdProduct = await tx.product.create({
                data: {
                    name,
                    slug,
                    sku,
                    description: payload.description?.trim() || null,
                    shortDescription: payload.shortDescription?.trim() || null,
                    ...(payload.specifications ? { specifications: normalizeSpecifications(payload.specifications) } : {}),
                    categoryId: payload.categoryId,
                    brandId: payload.brandId || null,
                    price: payload.price,
                    salePrice: payload.salePrice ?? null,
                    costPrice: payload.costPrice ?? null,
                    discountType: payload.discountType ?? null,
                    discountValue: payload.discountValue ?? null,
                    discountStartAt: parseDateValue(payload.discountStartAt),
                    discountEndAt: parseDateValue(payload.discountEndAt),
                    stock,
                    lowStockThreshold,
                    stockStatus,
                    status: payload.status ?? "DRAFT",
                    isFeatured: Boolean(payload.isFeatured),
                    isTrending: Boolean(payload.isTrending),
                    isNewArrival: Boolean(payload.isNewArrival),
                    metaTitle: payload.metaTitle?.trim() || null,
                    metaDescription: payload.metaDescription?.trim() || null,
                    metaKeywords: payload.metaKeywords?.trim() || null,
                    createdById: userId || null,
                    updatedById: userId || null,
                },
            });

            await tx.inventory.create({
                data: {
                    productId: createdProduct.id,
                    quantity: stock,
                    lowStockThreshold,
                },
            });

            if (stock > 0) {
                await tx.inventoryLog.create({
                    data: {
                        productId: createdProduct.id,
                        productName: createdProduct.name,
                        type: "INCREASE",
                        quantity: stock,
                        note: "Initial product stock",
                        createdById: userId || null,
                    },
                });
            }

            await syncProductImages(tx, createdProduct.id, payload.images);
            await syncProductTags(tx, createdProduct.id, payload.tags);

            return tx.product.findUnique({
                where: { id: createdProduct.id },
                include: productInclude,
            });
        });

        if (!product) {
            throw new AppError(500, responseMessages.common.serverError);
        }

        return mapProduct(product);
    } catch (error) {
        throw error;
    }
};

const getProducts = async (filters: ProductListFilters = {}): Promise<ProductListResponse> => {
    try {
        const where = buildProductWhereClause(filters);
        const { page, limit, skip } = buildPagination(filters);

        // Price range / price sorting use the discounted price customers pay.
        if (needsEffectivePriceQuery(filters)) {
            const { pageIds, total } = await rankByEffectivePrice(where, {
                ...(typeof filters.minPrice !== "undefined" ? { minPrice: filters.minPrice } : {}),
                ...(typeof filters.maxPrice !== "undefined" ? { maxPrice: filters.maxPrice } : {}),
                ...(filters.sortBy ? { sortBy: filters.sortBy } : {}),
                skip,
                limit,
            });
            const products = pageIds.length
                ? await prisma.product.findMany({ where: { id: { in: pageIds } }, include: productInclude })
                : [];

            return {
                items: orderByIds(pageIds, products).map((product) => mapProduct(product)),
                meta: { total, page, limit, totalPage: Math.ceil(total / limit) },
            };
        }

        const [products, total] = await Promise.all([
            prisma.product.findMany({
                where,
                orderBy: buildProductOrderBy(filters.sortBy),
                skip,
                take: limit,
                include: productInclude,
            }),
            prisma.product.count({ where }),
        ]);

        return {
            items: products.map((product) => mapProduct(product)),
            meta: {
                total,
                page,
                limit,
                totalPage: Math.ceil(total / limit),
            },
        };
    } catch (error) {
        throw error;
    }
};

const getProductById = async (id: string) => {
    try {
        return getProductWithRelations(id);
    } catch (error) {
        throw error;
    }
};

const getProductBySlug = async (slug: string) => {
    try {
        const product = await prisma.product.findUnique({
            where: { slug },
            include: productInclude,
        });

        if (product) {
            return mapProduct(product);
        }

        // Old slug from before a rename: return the product under its current
        // slug; the storefront sees slug !== requested and issues a 301.
        const redirectedId = await resolveSlugRedirect("PRODUCT", slug);
        if (redirectedId) {
            return getProductWithRelations(redirectedId);
        }

        throw new AppError(404, responseMessages.common.notFound);
    } catch (error) {
        throw error;
    }
};

const updateProduct = async (id: string, payload: UpdateProductPayload, userId?: string) => {
    try {
        validateProductPayload(payload, true);

        const existingProduct = await prisma.product.findUnique({
            where: { id },
            select: {
                id: true,
                name: true,
                slug: true,
                sku: true,
                stock: true,
                lowStockThreshold: true,
                stockStatus: true,
                inventory: { select: { reservedQuantity: true } },
                price: true,
                salePrice: true,
                discountType: true,
                discountValue: true,
                discountStartAt: true,
                discountEndAt: true,
            },
        });

        if (!existingProduct) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        assertProductPricingRules(buildProductPricingState(payload, existingProduct));

        if (payload.categoryId) {
            await ensureProductCategoryExists(payload.categoryId);
        }

        if (typeof payload.brandId !== "undefined") {
            await ensureProductBrandExists(payload.brandId);
        }

        const nextSku = payload.sku?.trim();
        if (nextSku) {
            await ensureProductSkuIsUnique(nextSku, id);
        }

        const nextName = payload.name?.trim();
        const slug = await generateUniqueProductSlug(nextSlugSource(payload.slug, existingProduct.slug), id);
        const stock = typeof payload.stock !== "undefined" ? Number(payload.stock) : existingProduct.stock;
        const lowStockThreshold = typeof payload.lowStockThreshold !== "undefined"
            ? Number(payload.lowStockThreshold)
            : existingProduct.lowStockThreshold;
        // Same rules as the inventory module: keep an admin-set COMING_SOON
        // unless stockStatus is sent, and never drop below reserved stock.
        const requestedStockStatus = payload.stockStatus
            ?? (existingProduct.stockStatus === "COMING_SOON" || existingProduct.stockStatus === "HIDDEN"
                ? existingProduct.stockStatus
                : undefined);
        const stockStatus = calculateStockStatus(stock, lowStockThreshold, requestedStockStatus);
        const reservedQuantity = existingProduct.inventory?.reservedQuantity ?? 0;

        if (typeof payload.stock !== "undefined" && stock < reservedQuantity) {
            throw new AppError(400, `Stock cannot be lower than the reserved quantity (${reservedQuantity})`);
        }

        const product = await prisma.$transaction(async (tx) => {
            await recordSlugChange(tx, "PRODUCT", id, existingProduct.slug, slug);

            await tx.product.update({
                where: { id },
                data: {
                    ...(nextName ? { name: nextName } : {}),
                    slug,
                    ...(nextSku ? { sku: nextSku } : {}),
                    ...(typeof payload.description !== "undefined" ? { description: payload.description?.trim() || null } : {}),
                    ...(typeof payload.shortDescription !== "undefined" ? { shortDescription: payload.shortDescription?.trim() || null } : {}),
                    // null or [] clears the specification table.
                    ...(typeof payload.specifications !== "undefined" ? {
                        specifications: payload.specifications && payload.specifications.length
                            ? normalizeSpecifications(payload.specifications)
                            : Prisma.DbNull,
                    } : {}),
                    ...(typeof payload.categoryId !== "undefined" ? { categoryId: payload.categoryId } : {}),
                    ...(typeof payload.brandId !== "undefined" ? { brandId: payload.brandId || null } : {}),
                    ...(typeof payload.price !== "undefined" ? { price: payload.price } : {}),
                    ...(typeof payload.salePrice !== "undefined" ? { salePrice: payload.salePrice } : {}),
                    ...(typeof payload.costPrice !== "undefined" ? { costPrice: payload.costPrice } : {}),
                    ...(typeof payload.discountType !== "undefined" ? { discountType: payload.discountType } : {}),
                    ...(typeof payload.discountValue !== "undefined" ? { discountValue: payload.discountValue } : {}),
                    ...(typeof payload.discountStartAt !== "undefined" ? { discountStartAt: parseDateValue(payload.discountStartAt) } : {}),
                    ...(typeof payload.discountEndAt !== "undefined" ? { discountEndAt: parseDateValue(payload.discountEndAt) } : {}),
                    ...(typeof payload.stock !== "undefined" ? { stock } : {}),
                    ...(typeof payload.lowStockThreshold !== "undefined" ? { lowStockThreshold } : {}),
                    ...(
                        typeof payload.stock !== "undefined"
                        || typeof payload.lowStockThreshold !== "undefined"
                        || typeof payload.stockStatus !== "undefined"
                            ? { stockStatus }
                            : {}
                    ),
                    ...(typeof payload.status !== "undefined" ? { status: payload.status } : {}),
                    ...(typeof payload.isFeatured !== "undefined" ? { isFeatured: payload.isFeatured } : {}),
                    ...(typeof payload.isTrending !== "undefined" ? { isTrending: payload.isTrending } : {}),
                    ...(typeof payload.isNewArrival !== "undefined" ? { isNewArrival: payload.isNewArrival } : {}),
                    ...(typeof payload.metaTitle !== "undefined" ? { metaTitle: payload.metaTitle?.trim() || null } : {}),
                    ...(typeof payload.metaDescription !== "undefined" ? { metaDescription: payload.metaDescription?.trim() || null } : {}),
                    ...(typeof payload.metaKeywords !== "undefined" ? { metaKeywords: payload.metaKeywords?.trim() || null } : {}),
                    updatedById: userId || null,
                },
            });

            if (typeof payload.stock !== "undefined" || typeof payload.lowStockThreshold !== "undefined") {
                await tx.inventory.upsert({
                    where: { productId: id },
                    update: {
                        quantity: stock,
                        lowStockThreshold,
                    },
                    create: {
                        productId: id,
                        quantity: stock,
                        lowStockThreshold,
                    },
                });

                const quantityDifference = stock - existingProduct.stock;
                if (quantityDifference !== 0) {
                    await tx.inventoryLog.create({
                        data: {
                            productId: id,
                            productName: nextName || existingProduct.name,
                            type: quantityDifference > 0 ? "INCREASE" : "DECREASE",
                            quantity: Math.abs(quantityDifference),
                            note: "Product stock updated",
                            createdById: userId || null,
                        },
                    });
                }
            }

            await syncProductImages(tx, id, payload.images);
            await syncProductTags(tx, id, payload.tags);

            return tx.product.findUnique({
                where: { id },
                include: productInclude,
            });
        });

        if (!product) {
            throw new AppError(500, responseMessages.common.serverError);
        }

        return mapProduct(product);
    } catch (error) {
        throw error;
    }
};

const deleteProduct = async (id: string) => {
    try {
        const existingProduct = await prisma.product.findUnique({
            where: { id },
            select: {
                id: true,
                name: true,
                _count: {
                    select: { orderItems: true, reviews: true, inventoryLogs: true },
                },
            },
        });

        if (!existingProduct) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        // A hard delete cascades to reviews and inventory logs (schema:
        // onDelete: Cascade), silently erasing customer reviews and the stock
        // audit trail. Anything with history is archived instead (hidden from
        // the storefront, restorable); only a product with no history at all —
        // e.g. created by mistake — is really deleted.
        const { orderItems, reviews, inventoryLogs } = existingProduct._count;
        if (orderItems > 0 || reviews > 0 || inventoryLogs > 0) {
            const archivedProduct = await prisma.product.update({
                where: { id },
                data: { status: "ARCHIVED" },
                include: productInclude,
            });

            return mapProduct(archivedProduct);
        }

        const deletedProduct = await prisma.product.delete({
            where: { id },
        });

        return {
            id: deletedProduct.id,
            name: deletedProduct.name,
        };
    } catch (error) {
        throw error;
    }
};

// "Related products" for the detail page: published products from the same
// category first (featured, then newest); if that's not enough, top up with
// products sharing a tag. Never the product itself.
const getRelatedProducts = async (id: string, limit = 8) => {
    const product = await prisma.product.findUnique({
        where: { id },
        select: { id: true, categoryId: true, tags: { select: { tagId: true } } },
    });

    if (!product) {
        throw new AppError(404, responseMessages.common.notFound);
    }

    const orderBy: Prisma.ProductOrderByWithRelationInput[] = [{ isFeatured: "desc" }, { createdAt: "desc" }];
    const sameCategory = await prisma.product.findMany({
        where: { ...STOREFRONT_PRODUCT_WHERE, categoryId: product.categoryId, id: { not: id } },
        orderBy,
        take: limit,
        include: productInclude,
    });

    const tagIds = product.tags.map((tag) => tag.tagId);
    const remaining = limit - sameCategory.length;
    const sharedTags = remaining > 0 && tagIds.length
        ? await prisma.product.findMany({
            where: {
                ...STOREFRONT_PRODUCT_WHERE,
                id: { notIn: [id, ...sameCategory.map((item) => item.id)] },
                tags: { some: { tagId: { in: tagIds } } },
            },
            orderBy,
            take: remaining,
            include: productInclude,
        })
        : [];

    return [...sameCategory, ...sharedTags].map((item) => mapProduct(item));
};

// Atomic increment via raw SQL on purpose: prisma.product.update() would also
// set updatedAt (@updatedAt), so every page view would look like a content
// edit (sitemap lastmod, "recently updated" sorting). The column has no
// ON UPDATE clause, so MySQL leaves updatedAt untouched here.
const incrementViewCount = async (id: string) => {
    await prisma.$executeRaw`UPDATE products SET viewCount = viewCount + 1 WHERE id = ${id}`;
};

export const ProductService = {
    createProduct,
    getProducts,
    getProductById,
    getProductBySlug,
    updateProduct,
    deleteProduct,
    incrementViewCount,
    getRelatedProducts,
};
