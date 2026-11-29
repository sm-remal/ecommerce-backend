import crypto from "node:crypto";
import config from "../config";
import { AppError } from "./AppError";

type CloudinaryResourceType = "image" | "video" | "raw" | "auto";

type CloudinaryUploadOptions = {
    file: string | { buffer: Buffer; mimeType: string; fileName: string };
    folder?: string;
    fileName?: string;
    resourceType?: CloudinaryResourceType;
    optimizeImage?: boolean;
};

type CloudinaryUploadResult = {
    url: string;
    secureUrl: string;
    publicId: string;
    resourceType: string;
    bytes: number;
    originalFilename: string | null;
};

const getCloudinaryConfig = () => {
    if (!config.cloudinary_cloud_name || !config.cloudinary_api_key || !config.cloudinary_api_secret) {
        throw new AppError(500, "Cloudinary is not configured");
    }

    return {
        cloudName: config.cloudinary_cloud_name,
        apiKey: config.cloudinary_api_key,
        apiSecret: config.cloudinary_api_secret,
        folder: config.cloudinary_folder,
    };
};

// "My Photo (1).JPG" → "my-photo-1-3f9a2c". Safe characters only, no
// extension, plus a random suffix: signed uploads overwrite an existing
// asset with the same public_id, so two "image.jpg" uploads must not collide.
const toPublicId = (fileName: string) => {
    const base = fileName
        .replace(/\.[^.]+$/, "")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || "file";

    return `${base}-${crypto.randomBytes(3).toString("hex")}`;
};

const signParams = (params: Record<string, string | number | undefined>, apiSecret: string) => {
    const payload = Object.entries(params)
        .filter(([, value]) => typeof value !== "undefined" && value !== "")
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => `${key}=${value}`)
        .join("&");

    return crypto.createHash("sha1").update(`${payload}${apiSecret}`).digest("hex");
};

const parseCloudinaryResponse = async <T>(response: Response): Promise<T> => {
    const data = await response.json().catch(() => undefined) as { error?: { message?: string } } | undefined;

    if (!response.ok) {
        // Never forward Cloudinary's status as-is: its 401 (bad API key)
        // would look like "your session expired" to the admin frontend.
        // 400 = problem with the uploaded file (show it); anything else is
        // an upstream/config failure → 502.
        console.error("Cloudinary request failed", response.status, data?.error?.message);
        if (response.status === 400) {
            throw new AppError(400, data?.error?.message || "The file was rejected by the image service");
        }

        throw new AppError(502, "Image service is unavailable, please try again later");
    }

    return data as T;
};

export const uploadToCloudinary = async (options: CloudinaryUploadOptions): Promise<CloudinaryUploadResult> => {
    const cloudinary = getCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = options.folder || cloudinary.folder;
    const resourceType = options.resourceType || "auto";
    // Every parameter sent besides file/api_key/resource_type must be part of
    // the signature; public_id was sent unsigned, so uploads with a file name
    // were always rejected with "Invalid Signature".
    const publicId = options.fileName ? toPublicId(options.fileName) : undefined;
    // README "Image Optimization": store images as WebP, at most 2000 px on
    // the long side, with Cloudinary's automatic quality — a 5 MB phone photo
    // typically ends up around 200-400 KB. Applied once at upload ("incoming
    // transformation"), so every URL served afterwards is already small.
    const optimization = options.optimizeImage
        ? { format: "webp", transformation: "c_limit,w_2000,h_2000/q_auto:good" }
        : {};
    const signature = signParams({
        folder,
        timestamp,
        ...(publicId ? { public_id: publicId } : {}),
        ...optimization,
    }, cloudinary.apiSecret);
    const formData = new FormData();

    // A Buffer (multipart upload) is sent as a real file part; a string is a
    // data URI or remote URL (legacy JSON upload).
    if (typeof options.file === "string") {
        formData.append("file", options.file);
    } else {
        formData.append("file", new Blob([new Uint8Array(options.file.buffer)], { type: options.file.mimeType }), options.file.fileName);
    }
    formData.append("api_key", cloudinary.apiKey);
    formData.append("timestamp", String(timestamp));
    formData.append("signature", signature);
    formData.append("folder", folder);

    if (publicId) {
        formData.append("public_id", publicId);
    }

    for (const [key, value] of Object.entries(optimization)) {
        formData.append(key, value);
    }

    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudinary.cloudName}/${resourceType}/upload`, {
        method: "POST",
        body: formData,
    });

    const data = await parseCloudinaryResponse<{
        secure_url: string;
        url: string;
        public_id: string;
        resource_type: string;
        bytes: number;
        original_filename?: string;
    }>(response);

    return {
        url: data.url,
        secureUrl: data.secure_url,
        publicId: data.public_id,
        resourceType: data.resource_type,
        bytes: data.bytes,
        originalFilename: data.original_filename || null,
    };
};

export const deleteFromCloudinary = async (publicId: string, resourceType: CloudinaryResourceType = "image") => {
    const cloudinary = getCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signParams({ public_id: publicId, timestamp }, cloudinary.apiSecret);
    const formData = new FormData();

    formData.append("public_id", publicId);
    formData.append("api_key", cloudinary.apiKey);
    formData.append("timestamp", String(timestamp));
    formData.append("signature", signature);

    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudinary.cloudName}/${resourceType}/destroy`, {
        method: "POST",
        body: formData,
    });

    return parseCloudinaryResponse<{ result: string }>(response);
};
