import { Router } from "express";
import { authMiddleware, requireAdmin } from "../../middleware/auth";
import { validateRequest } from "../../middleware/validateRequest";
import { MediaController } from "./media.controller";
import { validateMediaPayload } from "./media.validation";
import { singleImageUpload } from "../../middleware/upload";

const router = Router();

router.get("/", authMiddleware, requireAdmin, MediaController.getMediaList);
// multipart/form-data (field "file", ≤ 5 MB image) or legacy JSON base64.
// Auth runs first so anonymous requests are rejected before any upload is
// buffered; validation happens in the service (it depends on which form).
router.post("/upload", authMiddleware, requireAdmin, singleImageUpload, MediaController.uploadMedia);
router.get("/:id", authMiddleware, requireAdmin, MediaController.getMediaById);
router.post("/", authMiddleware, requireAdmin, validateRequest({ body: (body) => validateMediaPayload(body as Parameters<typeof validateMediaPayload>[0]) }), MediaController.createMedia);
router.patch("/:id", authMiddleware, requireAdmin, validateRequest({ body: (body) => validateMediaPayload(body as Parameters<typeof validateMediaPayload>[0], true) }), MediaController.updateMedia);
router.delete("/:id", authMiddleware, requireAdmin, MediaController.deleteMedia);

export const MediaRoutes = router;
