import { Router } from "express";
import { authMiddleware, optionalAuth, requireAdmin } from "../../middleware/auth";
import { validateRequest } from "../../middleware/validateRequest";
import { ProductController } from "./product.controller";
import { validateProductPayload } from "./product.validation";

const router = Router();

// Public reads: guests only see PUBLISHED products without costPrice; an admin
// token (optional) unlocks drafts, archived items and cost price.
router.get("/", optionalAuth, ProductController.getProducts);
router.get("/slug/:slug", optionalAuth, ProductController.getProductBySlug);
router.get("/:id/related", ProductController.getRelatedProducts);
router.get("/:id", optionalAuth, ProductController.getProductById);
router.post("/", authMiddleware, requireAdmin, validateRequest({ body: (body) => validateProductPayload(body as Parameters<typeof validateProductPayload>[0]) }), ProductController.createProduct);
router.patch("/:id", authMiddleware, requireAdmin, validateRequest({ body: (body) => validateProductPayload(body as Parameters<typeof validateProductPayload>[0], true) }), ProductController.updateProduct);
router.delete("/:id", authMiddleware, requireAdmin, ProductController.deleteProduct);

export const ProductRoutes = router;
