import { Router } from "express";
import { authMiddleware, optionalAuth, requireAdmin } from "../../middleware/auth";
import { validateRequest } from "../../middleware/validateRequest";
import { OrderController } from "./order.controller";
import {
    parseCreateOrderPayload,
    parseOrderListFilters,
    parseUpdateOrderPayload,
    parseUpdateOrderStatusPayload,
} from "./order.validation";

const router = Router();

router.get("/", authMiddleware, requireAdmin, validateRequest({ query: parseOrderListFilters }), OrderController.getOrders);
router.get("/number/:orderNumber", authMiddleware, requireAdmin, OrderController.getOrderByNumber);
router.get("/:id", authMiddleware, requireAdmin, OrderController.getOrderById);
// Public inquiry; an admin token (optional) allows manual lines and bypasses
// publish/stock checks so staff can log phone/WhatsApp orders.
router.post("/", optionalAuth, validateRequest({ body: parseCreateOrderPayload }), OrderController.createOrder);
router.patch("/:id", authMiddleware, requireAdmin, validateRequest({ body: parseUpdateOrderPayload }), OrderController.updateOrder);
router.patch("/:id/status", authMiddleware, requireAdmin, validateRequest({ body: parseUpdateOrderStatusPayload }), OrderController.updateOrderStatus);
router.delete("/:id", authMiddleware, requireAdmin, OrderController.deleteOrder);

export const OrderRoutes = router;
