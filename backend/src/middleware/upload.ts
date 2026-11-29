import type { NextFunction, Request, RequestHandler, Response } from "express";
import multer from "multer";
import { AppError } from "../utility/AppError";

// README: admins upload phone photos up to 5 MB; Cloudinary shrinks them to
// ~200-400 KB WebP. Multipart (not base64-in-JSON, which is capped by the
// 1 MB JSON body limit and inflates files by 33%).
export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;

type ImageKind = { mime: string; extension: string };

// Decide the type from the file's first bytes. The client-sent Content-Type
// and file name are attacker-controlled and are never trusted on their own.
export const detectImageType = (buffer: Buffer): ImageKind | undefined => {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return { mime: "image/jpeg", extension: "jpg" };
    }

    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return { mime: "image/png", extension: "png" };
    }

    if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
        return { mime: "image/webp", extension: "webp" };
    }

    if (buffer.length >= 6 && ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6))) {
        return { mime: "image/gif", extension: "gif" };
    }

    return undefined;
};

const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_IMAGE_UPLOAD_BYTES,
        files: 1,
        fields: 10,
        fieldSize: 1024,
    },
}).single("file");

// Parses a single `file` field from multipart/form-data. Requests that are
// not multipart pass straight through (the legacy JSON/base64 path still
// works). On success req.file.buffer holds a verified image.
export const singleImageUpload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    imageUpload(req, res, (error: unknown) => {
        if (error instanceof multer.MulterError) {
            next(new AppError(
                error.code === "LIMIT_FILE_SIZE" ? 413 : 400,
                error.code === "LIMIT_FILE_SIZE"
                    ? `Image is too large. Maximum size is ${MAX_IMAGE_UPLOAD_BYTES / (1024 * 1024)} MB`
                    : `Upload error: ${error.message}`,
            ));
            return;
        }

        if (error) {
            next(error);
            return;
        }

        if (req.file) {
            const kind = detectImageType(req.file.buffer);
            if (!kind) {
                next(new AppError(415, "Only JPG, PNG, WebP or GIF images can be uploaded"));
                return;
            }

            req.file.mimetype = kind.mime;
        }

        next();
    });
};
