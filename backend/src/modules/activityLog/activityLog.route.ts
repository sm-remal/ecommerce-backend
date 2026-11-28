import { Router } from "express";
import { authMiddleware, requireAdmin } from "../../middleware/auth";
import { validateRequest } from "../../middleware/validateRequest";
import { ActivityLogController } from "./activityLog.controller";
import { parseActivityLogFilters } from "./activityLog.validation";

const router = Router();

router.get("/", authMiddleware, requireAdmin, validateRequest({ query: parseActivityLogFilters }), ActivityLogController.getActivityLogs);
router.get("/:id", authMiddleware, requireAdmin, ActivityLogController.getActivityLogById);
// The audit trail is append-only and written by the server (utility/auditLog).
// No POST (anyone could forge entries with another admin's name/IP) and no
// DELETE (an admin could erase their own tracks).

export const ActivityLogRoutes = router;
