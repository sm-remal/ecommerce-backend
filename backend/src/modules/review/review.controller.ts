import type { Request, Response } from "express";
import asyncHandler from "../../utility/asyncHandler";
import { AppError } from "../../utility/AppError";
import { responseMessages } from "../../utility/responseMessages";
import sendResponse from "../../utility/sendResponse";
import { isAdminRequest, type AuthenticatedRequest } from "../../middleware/auth";
import { ReviewService } from "./review.service";
import {
    parseCreateReviewPayload,
    parseReviewListFilters,
    parseUpdateReviewPayload,
    parseUpdateReviewStatusPayload,
    toPublicReview,
} from "./review.validation";

const getParamValue = (value: unknown) => typeof value === "string" ? value : undefined;

const createReview = asyncHandler(async (req: Request, res: Response) => {
    const review = await ReviewService.createReview(parseCreateReviewPayload(req.body));

    sendResponse(res, 201, {
        success: true,
        message: responseMessages.review.created,
        data: review,
    });
});

const getReviews = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const isAdmin = isAdminRequest(req);
    const filters = parseReviewListFilters(req.query);

    // Guests only ever see approved reviews (no moderation queue, no emails).
    if (!isAdmin) {
        filters.status = true;
    }

    const reviews = await ReviewService.getReviews(filters, { allowEmailSearch: isAdmin });

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.review.listed,
        data: isAdmin
            ? reviews
            : { ...reviews, items: reviews.items.map(toPublicReview) },
    });
});

const getReviewById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = getParamValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const review = await ReviewService.getReviewById(id);

    if (isAdminRequest(req)) {
        sendResponse(res, 200, {
            success: true,
            message: responseMessages.review.found,
            data: review,
        });
        return;
    }

    if (!review.status) {
        throw new AppError(404, responseMessages.common.notFound);
    }

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.review.found,
        data: toPublicReview(review),
    });
});

const getReviewStatsByProduct = asyncHandler(async (req: Request, res: Response) => {
    const productId = getParamValue(req.params.productId);
    if (!productId) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const stats = await ReviewService.getReviewStatsByProduct(productId);

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.review.stats,
        data: stats,
    });
});

const updateReview = asyncHandler(async (req: Request, res: Response) => {
    const id = getParamValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const review = await ReviewService.updateReview(id, parseUpdateReviewPayload(req.body));

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.review.updated,
        data: review,
    });
});

const updateReviewStatus = asyncHandler(async (req: Request, res: Response) => {
    const id = getParamValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const review = await ReviewService.updateReviewStatus(id, parseUpdateReviewStatusPayload(req.body));

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.review.statusUpdated,
        data: review,
    });
});

const deleteReview = asyncHandler(async (req: Request, res: Response) => {
    const id = getParamValue(req.params.id);
    if (!id) {
        throw new AppError(400, responseMessages.common.invalidInput);
    }

    const review = await ReviewService.deleteReview(id);

    sendResponse(res, 200, {
        success: true,
        message: responseMessages.review.deleted,
        data: review,
    });
});

export const ReviewController = {
    createReview,
    getReviews,
    getReviewById,
    getReviewStatsByProduct,
    updateReview,
    updateReviewStatus,
    deleteReview,
};
