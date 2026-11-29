import { prisma } from "../../lib/prisma";
import { AppError } from "../../utility/AppError";
import { deleteFromCloudinary, uploadToCloudinary } from "../../utility/cloudinary";
import { buildPagination, buildPaginationMeta } from "../../utility/pagination";
import { responseMessages } from "../../utility/responseMessages";
import type { CreateMediaPayload, MediaListFilters, MediaType, UpdateMediaPayload, UploadMediaPayload } from "./media.interface";
import {
    buildCreateMediaData,
    buildMediaWhereClause,
    buildUpdateMediaData,
    ensureMediaUploaderExists,
    mapMedia,
    mediaInclude,
    validateMediaPayload,
    validateUploadMediaPayload,
} from "./media.validation";

const getCloudinaryResourceType = (type?: MediaType) => {
    if (type === "VIDEO") {
        return "video";
    }

    if (type === "DOCUMENT") {
        return "raw";
    }

    return "image";
};

const createMedia = async (payload: CreateMediaPayload, userId?: string) => {
    try {
        validateMediaPayload(payload);

        const uploadedById = payload.uploadedById || userId || null;
        await ensureMediaUploaderExists(uploadedById);

        const media = await prisma.media.create({
            data: buildCreateMediaData(payload, uploadedById),
            include: mediaInclude,
        });

        return mapMedia(media);
    } catch (error) {
        throw error;
    }
};

// Two ways in:
// - multipart/form-data with a `file` field (preferred; up to 5 MB, verified
//   as an image by the upload middleware), or
// - legacy JSON `{ file: "<data URI or URL>" }`, limited by the 1 MB JSON body.
// Images are converted to optimized WebP by Cloudinary either way.
const uploadMedia = async (payload: Partial<UploadMediaPayload>, userId?: string, uploadedFile?: Express.Multer.File) => {
    try {
        if (!uploadedFile) {
            validateUploadMediaPayload(payload as UploadMediaPayload);
        } else if (payload.folder && payload.folder.length > 120) {
            throw new AppError(400, "Folder must be 120 characters or less");
        }
        await ensureMediaUploaderExists(userId);

        const type = uploadedFile ? "IMAGE" : payload.type ?? "IMAGE";
        const requestedFileName = payload.fileName?.trim() || uploadedFile?.originalname;

        const uploaded = await uploadToCloudinary({
            file: uploadedFile
                ? { buffer: uploadedFile.buffer, mimeType: uploadedFile.mimetype, fileName: uploadedFile.originalname || "upload" }
                : payload.file!.trim(),
            resourceType: getCloudinaryResourceType(type),
            optimizeImage: type === "IMAGE",
            ...(payload.folder?.trim() ? { folder: payload.folder.trim() } : {}),
            ...(requestedFileName ? { fileName: requestedFileName } : {}),
        });

        const fileName = requestedFileName || uploaded.originalFilename || undefined;
        const media = await prisma.media.create({
            data: buildCreateMediaData({
                url: uploaded.secureUrl,
                publicId: uploaded.publicId,
                type,
                size: uploaded.bytes,
                ...(fileName ? { fileName } : {}),
            }, userId || null),
            include: mediaInclude,
        });

        return mapMedia(media);
    } catch (error) {
        throw error;
    }
};

const getMediaList = async (filters: MediaListFilters = {}) => {
    try {
        const where = buildMediaWhereClause(filters);
        const { page, limit, skip } = buildPagination(filters);
        const [media, total] = await Promise.all([
            prisma.media.findMany({
                where,
                orderBy: [
                    { createdAt: "desc" },
                ],
                skip,
                take: limit,
                include: mediaInclude,
            }),
            prisma.media.count({ where }),
        ]);

        return {
            items: media.map((item) => mapMedia(item)),
            total,
            meta: buildPaginationMeta(total, page, limit),
        };
    } catch (error) {
        throw error;
    }
};

const getMediaById = async (id: string) => {
    try {
        const media = await prisma.media.findUnique({
            where: { id },
            include: mediaInclude,
        });

        if (!media) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        return mapMedia(media);
    } catch (error) {
        throw error;
    }
};

const updateMedia = async (id: string, payload: UpdateMediaPayload) => {
    try {
        validateMediaPayload(payload, true);

        const existingMedia = await prisma.media.findUnique({
            where: { id },
            select: { id: true },
        });

        if (!existingMedia) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        if (typeof payload.uploadedById !== "undefined") {
            await ensureMediaUploaderExists(payload.uploadedById);
        }

        const media = await prisma.media.update({
            where: { id },
            data: buildUpdateMediaData(payload),
            include: mediaInclude,
        });

        return mapMedia(media);
    } catch (error) {
        throw error;
    }
};

const deleteMedia = async (id: string) => {
    try {
        const existingMedia = await prisma.media.findUnique({
            where: { id },
            select: {
                id: true,
                url: true,
                publicId: true,
            },
        });

        if (!existingMedia) {
            throw new AppError(404, responseMessages.common.notFound);
        }

        const deletedMedia = await prisma.media.delete({
            where: { id },
        });

        if (deletedMedia.publicId) {
            await deleteFromCloudinary(deletedMedia.publicId, getCloudinaryResourceType(deletedMedia.type));
        }

        return {
            id: deletedMedia.id,
            url: deletedMedia.url,
            publicId: deletedMedia.publicId,
        };
    } catch (error) {
        throw error;
    }
};

export const MediaService = {
    createMedia,
    uploadMedia,
    getMediaList,
    getMediaById,
    updateMedia,
    deleteMedia,
};
