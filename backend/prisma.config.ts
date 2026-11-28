import "dotenv/config";
import { defineConfig } from "prisma/config";

// Same resolution as src/config: DATABASE_URL first, otherwise build it from
// DATABASE_HOST/PORT/USER/PASSWORD/NAME so migrations and the app always
// target the same database.
const buildDatabaseUrl = () => {
    if (process.env.DATABASE_URL) {
        return process.env.DATABASE_URL;
    }

    const { DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD, DATABASE_NAME } = process.env;
    if (!DATABASE_HOST || !DATABASE_USER || !DATABASE_NAME) {
        throw new Error("Set DATABASE_URL (or DATABASE_HOST, DATABASE_USER and DATABASE_NAME)");
    }

    const credentials = `${encodeURIComponent(DATABASE_USER)}:${encodeURIComponent(DATABASE_PASSWORD || "")}`;
    return `mysql://${credentials}@${DATABASE_HOST}:${DATABASE_PORT || 3306}/${encodeURIComponent(DATABASE_NAME)}`;
};

export default defineConfig({
    schema: "prisma/schema.prisma",
    migrations: {
        path: "prisma/migrations",
    },
    datasource: {
        url: buildDatabaseUrl(),
    },
});
