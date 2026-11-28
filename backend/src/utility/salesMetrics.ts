import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { BUSINESS_UTC_OFFSET_HOURS } from "./businessTime";

// Orders that represent real sales. PENDING inquiries are unconfirmed and
// CANCELLED ones never happened, so neither may count towards revenue,
// sales totals, average order value or best-selling products.
export const REVENUE_ORDER_STATUSES = ["CONFIRMED", "PROCESSING", "COMPLETED"] as const;

export const revenueOrderWhere = { status: { in: [...REVENUE_ORDER_STATUSES] } };

type SeriesRow = { bucket: string; orders: bigint | number; revenue: string | number | null };

// Orders and revenue grouped per Dhaka day or month, computed in MySQL so the
// whole order table is never loaded into Node memory.
export const getRevenueSeries = async (
    granularity: "day" | "month",
    range: { gte?: Date; lt?: Date },
) => {
    const format = granularity === "day" ? "%Y-%m-%d" : "%Y-%m";
    const conditions = [
        Prisma.sql`status IN (${Prisma.join([...REVENUE_ORDER_STATUSES])})`,
        ...(range.gte ? [Prisma.sql`createdAt >= ${range.gte}`] : []),
        ...(range.lt ? [Prisma.sql`createdAt < ${range.lt}`] : []),
    ];

    const rows = await prisma.$queryRaw<SeriesRow[]>`
        SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL ${BUSINESS_UTC_OFFSET_HOURS} HOUR), ${format}) AS bucket,
               COUNT(*) AS orders,
               COALESCE(SUM(estimatedTotal), 0) AS revenue
        FROM order_requests
        WHERE ${Prisma.join(conditions, " AND ")}
        GROUP BY bucket
        ORDER BY bucket ASC`;

    return rows.map((row) => ({
        bucket: row.bucket,
        orders: Number(row.orders),
        revenue: Number(row.revenue || 0),
    }));
};
