import dotenv from "dotenv";
import path from "path"
import { z } from "zod";

dotenv.config({ path: path.join(process.cwd(), ".env") });

const optionalString = z.preprocess((value) => value === "" ? undefined : value, z.string().optional());

// z.coerce.boolean() uses Boolean(value), so the string "false" becomes true.
// stringbool() parses "true"/"false"/"1"/"0"/"yes"/"no"/"on"/"off" correctly.
const envBoolean = (defaultValue: boolean) => z.preprocess(
    (value) => value === "" ? undefined : value,
    z.stringbool().default(defaultValue),
);

const envSchema = z.object({
    // Required on purpose: defaulting to "development" on a forgotten
    // production setting would enable stack traces and insecure cookies.
    NODE_ENV: z.enum(["development", "test", "production"], {
        error: "NODE_ENV is required and must be development, test or production",
    }),
    PORT: z.coerce.number().int().positive().default(5000),
    // Single source of truth for both the app and `prisma migrate`, so they can
    // never point at different databases. DATABASE_HOST/USER/PASSWORD/NAME/PORT
    // are still accepted as a fallback for older .env files.
    DATABASE_URL: optionalString,
    DATABASE_HOST: optionalString,
    DATABASE_PORT: z.coerce.number().int().positive().default(3306),
    DATABASE_USER: optionalString,
    DATABASE_PASSWORD: z.string().default(""),
    DATABASE_NAME: optionalString,
    DATABASE_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
    APP_URL: optionalString,
    PASSWORD_RESET_URL: optionalString,
    BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    JWT_ACCESS_SECRETE: z.string().min(32, "JWT_ACCESS_SECRETE must be at least 32 characters"),
    JWT_REFRESH_SECRETE: z.string().min(32, "JWT_REFRESH_SECRETE must be at least 32 characters"),
    JWT_ACCESS_EXPIRES_IN: z.string().default("30m"),
    JWT_REFRESH_EXPIRES_IN: z.string().default("7d"),
    RESET_TOKEN_EXPIRES_IN_MINUTES: z.coerce.number().int().positive().default(15),
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    SMTP_SECURE: envBoolean(false),
    EMAIL_FROM: optionalString,
    ADMIN_EMAIL: optionalString,
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,
    // "" (as in .env.example) must fall back to the default, not upload to root.
    CLOUDINARY_FOLDER: z.preprocess((value) => value === "" ? undefined : value, z.string().default("perfect-gifts")),
    REDIS_URL: optionalString,
    // Number of reverse proxies in front of the app (e.g. 1 for Nginx), or
    // false. A number makes req.ip the client address as seen by the nearest
    // proxy. "true" trusts every hop, so clients can spoof X-Forwarded-For —
    // avoid it in production.
    TRUST_PROXY: z.preprocess(
        (value) => value === "" ? undefined : value,
        z.union([
            z.string().regex(/^\d+$/).transform(Number),
            z.stringbool(),
        ]).default(false),
    ),
}).superRefine((env, ctx) => {
    if (env.DATABASE_URL) {
        try {
            const url = new URL(env.DATABASE_URL);
            if (!["mysql:", "mariadb:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
                throw new Error("invalid");
            }
        } catch {
            ctx.addIssue({
                code: "custom",
                path: ["DATABASE_URL"],
                message: "DATABASE_URL must look like mysql://USER:PASSWORD@HOST:3306/DATABASE",
            });
        }
    } else if (!env.DATABASE_HOST || !env.DATABASE_USER || !env.DATABASE_NAME) {
        ctx.addIssue({
            code: "custom",
            path: ["DATABASE_URL"],
            message: "Set DATABASE_URL (or DATABASE_HOST, DATABASE_USER and DATABASE_NAME)",
        });
    }

    if (env.NODE_ENV === "production" && !env.REDIS_URL) {
        ctx.addIssue({
            code: "custom",
            path: ["REDIS_URL"],
            message: "REDIS_URL is required in production",
        });
    }
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
    const message = parsedEnv.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
    throw new Error(`Invalid environment configuration: ${message}`);
}

const env = parsedEnv.data;

const resolveDatabaseConnection = () => {
    if (env.DATABASE_URL) {
        const url = new URL(env.DATABASE_URL);
        return {
            host: url.hostname,
            port: url.port ? Number(url.port) : 3306,
            user: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
            database: decodeURIComponent(url.pathname.slice(1)),
        };
    }

    return {
        host: env.DATABASE_HOST!,
        port: env.DATABASE_PORT,
        user: env.DATABASE_USER!,
        password: env.DATABASE_PASSWORD,
        database: env.DATABASE_NAME!,
    };
};

const databaseConnection = resolveDatabaseConnection();

export default {
    node_env: env.NODE_ENV,
    port: env.PORT,
    database_url: env.DATABASE_URL,
    app_url: env.APP_URL,
    password_reset_url: env.PASSWORD_RESET_URL,
    bcrypt_salt_rounds: String(env.BCRYPT_SALT_ROUNDS),
    jwt_access_secrete: env.JWT_ACCESS_SECRETE,
    jwt_refresh_secrete: env.JWT_REFRESH_SECRETE,
    jwt_access_expires_in: env.JWT_ACCESS_EXPIRES_IN,
    jwt_refresh_expires_in: env.JWT_REFRESH_EXPIRES_IN,
    reset_token_expires_in_minutes: String(env.RESET_TOKEN_EXPIRES_IN_MINUTES),

    database: {
        ...databaseConnection,
        connectionLimit: env.DATABASE_CONNECTION_LIMIT,
    },

    smtp_host: env.SMTP_HOST,
    smtp_port: String(env.SMTP_PORT),
    smtp_user: env.SMTP_USER,
    smtp_password: env.SMTP_PASSWORD,
    smtp_secure: String(env.SMTP_SECURE),
    email_from: env.EMAIL_FROM,
    admin_email: env.ADMIN_EMAIL,

    cloudinary_cloud_name: env.CLOUDINARY_CLOUD_NAME,
    cloudinary_api_key: env.CLOUDINARY_API_KEY,
    cloudinary_api_secret: env.CLOUDINARY_API_SECRET,
    cloudinary_folder: env.CLOUDINARY_FOLDER,

    redis_url: env.REDIS_URL,
    trust_proxy: env.TRUST_PROXY,
}
