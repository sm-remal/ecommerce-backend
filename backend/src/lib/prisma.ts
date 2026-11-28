import { PrismaClient } from "../generated/prisma/client";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import config from "../config";

// Connection settings come from DATABASE_URL (see config), the same value
// `prisma migrate` uses, so the app and migrations always hit the same DB.
// The pool size is configurable (DATABASE_CONNECTION_LIMIT): the dashboard
// alone runs ~30 queries in parallel, so 5 was too small for several admins.
const adapter = new PrismaMariaDb({
    host: config.database.host,
    port: config.database.port,
    user: config.database.user,
    password: config.database.password,
    database: config.database.database,
    connectionLimit: config.database.connectionLimit,
});
const prisma = new PrismaClient({ adapter });

export { prisma };
