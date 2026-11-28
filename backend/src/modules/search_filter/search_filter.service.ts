import type { Prisma } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import {
    buildProductOrderBy,
    mapProduct,
    productInclude,
    toPublicProduct,
} from "../product/product.validation";
import { attachFinalPrices } from "../product/product.pricing";
import slugify from "../../utility/slugify";
import type {
    SearchFilterOptions,
    SearchFilterQuery,
    SearchFilterResult,
    SearchSuggestion,
} from "./search_filter.interface";

const defaultPublicStatus = "PUBLISHED";

const buildSearchPagination = (filters: SearchFilterQuery) => {
    const page = Math.max(Number(filters.page || 1), 1);
    const limit = Math.min(Math.max(Number(filters.limit || 10), 1), 100);

    return {
        page,
        limit,
        skip: (page - 1) * limit,
    };
};

const buildSearchFilterWhereClause = async (filters: SearchFilterQuery): Promise<Prisma.ProductWhereInput> => {
    try {
        const where: Prisma.ProductWhereInput = {
            // Public storefront search: always PUBLISHED, never honour a
            // client-supplied status (admins use /api/v1/products instead).
            status: defaultPublicStatus,
            // Products of a hidden/draft category must not leak through search.
            AND: [{ category: { status: "ACTIVE" } }],
        };

        if (filters.categoryId) {
            where.categoryId = filters.categoryId;
        }

        if (filters.categorySlug) {
            where.category = { slug: filters.categorySlug };
        }

        if (filters.brandId) {
            where.brandId = filters.brandId;
        }

        if (filters.brandSlug) {
            where.brand = { slug: filters.brandSlug };
        }

        if (filters.stockStatus) {
            where.stockStatus = filters.stockStatus;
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

        if (typeof filters.minPrice !== "undefined" || typeof filters.maxPrice !== "undefined") {
            where.price = {
                ...(typeof filters.minPrice !== "undefined" ? { gte: filters.minPrice } : {}),
                ...(typeof filters.maxPrice !== "undefined" ? { lte: filters.maxPrice } : {}),
            };
        }

        if (filters.hasDiscount) {
            // Only discounts that apply *now*: sale price (validated < price on
            // write), the product's own discount inside its date window, or a
            // running campaign targeting the product or its category.
            const now = new Date();
            const activeCampaign = { status: true, startDate: { lte: now }, endDate: { gte: now } };
            where.OR = [
                { salePrice: { not: null } },
                {
                    AND: [
                        { discountType: { not: null } },
                        { discountValue: { gt: 0 } },
                        { OR: [{ discountStartAt: null }, { discountStartAt: { lte: now } }] },
                        { OR: [{ discountEndAt: null }, { discountEndAt: { gte: now } }] },
                    ],
                },
                { discountProducts: { some: { discount: activeCampaign } } },
                { category: { discountCategories: { some: { discount: activeCampaign } } } },
            ];
        }

        if (filters.search?.trim()) {
            const search = filters.search.trim();
            const searchConditions: Prisma.ProductWhereInput[] = [
                { name: { contains: search } },
                { slug: { contains: search } },
                { sku: { contains: search } },
                { description: { contains: search } },
                { shortDescription: { contains: search } },
                { category: { name: { contains: search } } },
                { brand: { name: { contains: search } } },
                {
                    tags: {
                        some: {
                            tag: {
                                name: { contains: search },
                            },
                        },
                    },
                },
            ];

            where.AND = [
                ...(Array.isArray(where.AND) ? where.AND : []),
                { OR: searchConditions },
            ];
        }

        return where;
    } catch (error) {
        throw error;
    }
};

const getProductOrderBy = (sortBy: SearchFilterQuery["sortBy"]): Prisma.ProductOrderByWithRelationInput[] => {
    if (sortBy === "discount") {
        return [
            { discountValue: "desc" },
            { salePrice: "asc" },
            { createdAt: "desc" },
        ];
    }

    return buildProductOrderBy(sortBy);
};

// "Biggest discount first" depends on the *effective* discount (sale price,
// dated product discount, category/product campaigns), which SQL can't sort
// on directly. Rank the lightweight pricing rows of all matches in memory
// (a gift-shop catalog is small), then load full details for one page only.
const searchProductsByDiscount = async (
    where: Prisma.ProductWhereInput,
    page: number,
    limit: number,
    skip: number,
): Promise<SearchFilterResult> => {
    const pricingRows = await prisma.product.findMany({
        where,
        select: {
            id: true,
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

    const ranked = (await attachFinalPrices(pricingRows))
        .sort((a, b) => b.discountPercent - a.discountPercent || b.createdAt.getTime() - a.createdAt.getTime());
    const pageIds = ranked.slice(skip, skip + limit).map((row) => row.id);

    const products = pageIds.length
        ? await prisma.product.findMany({ where: { id: { in: pageIds } }, include: productInclude })
        : [];
    const byId = new Map(products.map((product) => [product.id, product]));
    const ordered = pageIds.flatMap((id) => {
        const product = byId.get(id);
        return product ? [toPublicProduct(mapProduct(product))] : [];
    });

    return {
        items: await attachFinalPrices(ordered),
        meta: {
            total: ranked.length,
            page,
            limit,
            totalPage: Math.ceil(ranked.length / limit),
        },
    };
};

const searchProducts = async (filters: SearchFilterQuery = {}): Promise<SearchFilterResult> => {
    try {
        const where = await buildSearchFilterWhereClause(filters);
        const { page, limit, skip } = buildSearchPagination(filters);

        if (filters.sortBy === "discount") {
            return searchProductsByDiscount(where, page, limit, skip);
        }

        const [products, total] = await Promise.all([
            prisma.product.findMany({
                where,
                orderBy: getProductOrderBy(filters.sortBy),
                skip,
                take: limit,
                include: productInclude,
            }),
            prisma.product.count({ where }),
        ]);

        return {
            items: await attachFinalPrices(products.map((product) => toPublicProduct(mapProduct(product)))),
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

const getSearchSuggestions = async (query: { search?: string; limit: number }): Promise<SearchSuggestion[]> => {
    try {
        const search = query.search?.trim();
        const productLimit = Math.max(Math.ceil(query.limit / 2), 1);
        const catalogLimit = Math.max(Math.floor(query.limit / 3), 1);
        const searchWhere = search ? { contains: search } : undefined;

        const [products, categories, brands, tags] = await Promise.all([
            prisma.product.findMany({
                where: {
                    status: defaultPublicStatus,
                    ...(searchWhere ? {
                        OR: [
                            { name: searchWhere },
                            { sku: searchWhere },
                            { slug: searchWhere },
                        ],
                    } : {}),
                },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    images: {
                        where: { isThumbnail: true },
                        select: { url: true },
                        take: 1,
                    },
                },
                orderBy: { viewCount: "desc" },
                take: productLimit,
            }),
            prisma.category.findMany({
                where: {
                    status: "ACTIVE",
                    ...(searchWhere ? { name: searchWhere } : {}),
                },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    image: true,
                },
                orderBy: { sortOrder: "asc" },
                take: catalogLimit,
            }),
            prisma.brand.findMany({
                where: {
                    status: "ACTIVE",
                    ...(searchWhere ? { name: searchWhere } : {}),
                },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    logo: true,
                },
                orderBy: { name: "asc" },
                take: catalogLimit,
            }),
            prisma.tag.findMany({
                where: searchWhere ? { name: searchWhere } : {},
                select: {
                    id: true,
                    name: true,
                    slug: true,
                },
                orderBy: { name: "asc" },
                take: catalogLimit,
            }),
        ]);

        return [
            ...products.map((product) => ({
                id: product.id,
                name: product.name,
                slug: product.slug,
                type: "PRODUCT" as const,
                image: product.images[0]?.url || null,
            })),
            ...categories.map((category) => ({
                id: category.id,
                name: category.name,
                slug: category.slug,
                type: "CATEGORY" as const,
                image: category.image,
            })),
            ...brands.map((brand) => ({
                id: brand.id,
                name: brand.name,
                slug: brand.slug,
                type: "BRAND" as const,
                image: brand.logo,
            })),
            ...tags.map((tag) => ({
                id: tag.id,
                name: tag.name,
                slug: tag.slug,
                type: "TAG" as const,
                image: null,
            })),
        ].slice(0, query.limit);
    } catch (error) {
        throw error;
    }
};

const getFilterOptions = async (): Promise<SearchFilterOptions> => {
    try {
        const [categories, brands, tags, priceRange] = await Promise.all([
            prisma.category.findMany({
                where: { status: "ACTIVE" },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    image: true,
                    _count: {
                        select: {
                            products: {
                                where: { status: defaultPublicStatus },
                            },
                        },
                    },
                },
                orderBy: [
                    { sortOrder: "asc" },
                    { name: "asc" },
                ],
            }),
            prisma.brand.findMany({
                where: { status: "ACTIVE" },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    logo: true,
                    _count: {
                        select: {
                            products: {
                                where: { status: defaultPublicStatus },
                            },
                        },
                    },
                },
                orderBy: { name: "asc" },
            }),
            prisma.tag.findMany({
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    _count: {
                        select: { products: true },
                    },
                },
                orderBy: { name: "asc" },
            }),
            prisma.product.aggregate({
                where: { status: defaultPublicStatus },
                _min: { price: true },
                _max: { price: true },
            }),
        ]);

        return {
            categories: categories.map((category) => ({
                id: category.id,
                name: category.name,
                slug: category.slug,
                image: category.image,
                productCount: category._count.products,
            })),
            brands: brands.map((brand) => ({
                id: brand.id,
                name: brand.name,
                slug: brand.slug,
                logo: brand.logo,
                productCount: brand._count.products,
            })),
            tags: tags.map((tag) => ({
                id: tag.id,
                name: tag.name,
                slug: tag.slug,
                productCount: tag._count.products,
            })),
            priceRange: {
                min: Number(priceRange._min.price || 0),
                max: Number(priceRange._max.price || 0),
            },
            stockStatuses: ["AVAILABLE", "LOW_STOCK", "OUT_OF_STOCK", "COMING_SOON"],
            sortOptions: [
                { label: "Newest", value: "newest" },
                { label: "Oldest", value: "oldest" },
                { label: "Price low to high", value: "price_low" },
                { label: "Price high to low", value: "price_high" },
                { label: "A-Z", value: "name_asc" },
                { label: "Z-A", value: "name_desc" },
                { label: "Discount", value: "discount" },
            ],
        };
    } catch (error) {
        throw error;
    }
};

export const SearchFilterService = {
    searchProducts,
    getSearchSuggestions,
    getFilterOptions,
};
