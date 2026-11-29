import type { Request, Response } from "express";
import asyncHandler from "../../utility/asyncHandler";
import { AppError } from "../../utility/AppError";
import {
    getQueryValue,
    parseBoolean,
    parseNumber,
    parseProductStatus,
    parseSortBy,
    parseStockStatus,
    isStorefrontVisible,
    toPublicProduct,
} from "./product.validation";
import { responseMessages } from "../../utility/responseMessages";
import sendResponse from "../../utility/sendResponse";
import { writeAuditLog } from "../../utility/auditLog";
import { isAdminRequest, type AuthenticatedRequest } from "../../middleware/auth";
import type { ProductItem, ProductListFilters } from "./product.interface";
import { ProductService } from "./product.service";
import { attachFinalPrice, attachFinalPrices } from "./product.pricing";

// Guests must not learn that a draft/archived/HIDDEN product exists → 404.
const ensureVisibleToRequester = (req: AuthenticatedRequest, product: ProductItem) => {
    if (isAdminRequest(req)) {
        return product;
    }

    if (!isStorefrontVisible(product)) {
        throw new AppError(404, responseMessages.common.notFound);
    }

    return toPublicProduct(product);
};

const createProduct = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const product = await ProductService.createProduct(req.body, req.user?.id);
    await writeAuditLog({
        req,
        action: "CREATE",
        module: "Product",
        description: `Created product ${product.name} (${product.id})`,
    });

    sendResponse(res, 201, {
        success: true,
        message: responseMessages.product.created,
        data: product,
    });
});

const getProducts = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const isAdmin = isAdminRequest(req);
    const filters: ProductListFilters = {};

    const search = getQueryValue(req.query.search);
    const categoryId = getQueryValue(req.query.categoryId);
    const brandId = getQueryValue(req.query.brandId);
    const tag = getQueryValue(req.query.tag);
    const status = parseProductStatus(req.query.status);
    const stockStatus = parseStockStatus(req.query.stockStatus);
    const sortBy = parseSortBy(req.query.sortBy);
    const isFeatured = parseBoolean(req.query.isFeatured);
    const isTrending = parseBoolean(req.query.isTrending);
    const isNewArrival = parseBoolean(req.query.isNewArrival);
    const minPrice = parseNumber(req.query.minPrice);
    const maxPrice = parseNumber(req.query.maxPrice);
    const page = parseNumber(req.query.page);
    const limit = parseNumber(req.query.limit);

    if (search) filters.search = search;
    if (categoryId) filters.categoryId = categoryId;
    if (brandId) filters.brandId = brandId;
    if (tag) filters.tag = tag;
    if (isAdmin) {
        if (status) filters.status = status;
    } else {
        filters.storefrontOnly = true;
    }
    if (stockStatus) filters.stockStatus = stockStatus;
    if (sortBy) filters.sortBy = sortBy;
    if (typeof isFeatured !== "undefined") filters.isFeatured = isFeatured;
    if (typeof isTrending !== "undefined") filters.isTrending = isTrending;
    if (typeof isNewArrival !== "undefined") filters.isNewArrival = isNewArrival;
    if (typeof minPrice !== "undefined") filters.minPrice = minPrice;
    if (typeof maxPrice !== "undefined") filters.maxPrice = maxPrice;
    if (typeof page !== "undefined") filters.page = page;
    if (typeof limit !== "undefined") filters.limit = limit;

    const products = await ProductService.getProducts(filters);

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.product.listed,
        data: {
            ...products,
            items: await attachFinalPrices(isAdmin ? products.items : products.items.map(toPublicProduct)),
        },
    });
});

const getProductById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = getQueryValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const product = await ProductService.getProductById(id);

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.product.found,
        data: await attachFinalPrice(ensureVisibleToRequester(req, product)),
    });
});

const getRelatedProducts = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = getQueryValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const requestedLimit = parseNumber(req.query.limit);
    const limit = Math.min(Math.max(Math.trunc(requestedLimit ?? 8), 1), 20);
    const related = await ProductService.getRelatedProducts(id, limit);

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.product.listed,
        data: await attachFinalPrices(related.map(toPublicProduct)),
    });
});

const getProductBySlug = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const slug = getQueryValue(req.params.slug);
    if (!slug) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const product = await ProductService.getProductBySlug(slug);
    const visibleProduct = ensureVisibleToRequester(req, product);

    // The storefront detail page loads products by slug; count those views
    // (not admin previews). Fire-and-forget so a counter never fails the page.
    if (!isAdminRequest(req)) {
        void ProductService.incrementViewCount(product.id).catch((error) => {
            console.error("Product view count update failed", error);
        });
    }

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.product.found,
        data: await attachFinalPrice(visibleProduct),
    });
});

const updateProduct = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = getQueryValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const product = await ProductService.updateProduct(id, req.body, req.user?.id);
    await writeAuditLog({
        req,
        action: "UPDATE",
        module: "Product",
        description: `Updated product ${product.name} (${product.id})`,
    });

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.product.updated,
        data: product,
    });
});

const deleteProduct = asyncHandler(async (req: Request, res: Response) => {
    const id = getQueryValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const product = await ProductService.deleteProduct(id);
    await writeAuditLog({
        req,
        action: "DELETE",
        module: "Product",
        description: `Deleted or archived product ${product.name} (${product.id})`,
    });

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.product.deleted,
        data: product,
    });
});

export const ProductController = {
    createProduct,
    getProducts,
    getProductById,
    getProductBySlug,
    getRelatedProducts,
    updateProduct,
    deleteProduct,
};
