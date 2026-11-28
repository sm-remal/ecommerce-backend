import { Router } from "express";
import { authMiddleware, requireAdmin } from "../../middleware/auth";
import { validateRequest } from "../../middleware/validateRequest";
import { CouponController } from "./coupon.controller";
import {
    couponListQuerySchema,
    createCouponSchema,
    updateCouponSchema,
    validateCouponSchema,
} from "./coupon.validation";

const router = Router();

// Listing/looking up coupons reveals every code (including inactive ones), so
// it is admin-only. Customers check a code via POST /validate instead.
router.get("/", authMiddleware, requireAdmin, validateRequest({ query: couponListQuerySchema }), CouponController.getCoupons);
router.get("/code/:code", authMiddleware, requireAdmin, CouponController.getCouponByCode);
router.get("/:id", authMiddleware, requireAdmin, CouponController.getCouponById);
router.post("/", authMiddleware, requireAdmin, validateRequest({ body: createCouponSchema }), CouponController.createCoupon);
router.post("/validate", validateRequest({ body: validateCouponSchema }), CouponController.validateCoupon);
router.patch("/:id", authMiddleware, requireAdmin, validateRequest({ body: updateCouponSchema }), CouponController.updateCoupon);
router.patch("/:id/use", authMiddleware, requireAdmin, CouponController.useCoupon);
router.delete("/:id", authMiddleware, requireAdmin, CouponController.deleteCoupon);

export const CouponRoutes = router;
