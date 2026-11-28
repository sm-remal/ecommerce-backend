import crypto from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { createClient, type RedisClientType } from "redis";
import config from "../config";
import { AppError } from "../utility/AppError";

type RateLimitRecord = {
    count: number;
    resetAt: number;
};

const rateLimitStore = new Map<string, RateLimitRecord>();
const defaultWindowMs = 15 * 60 * 1000;
const defaultMaxRequests = 300;
const authMaxRequests = 10;
const cleanupIntervalMs = 5 * 60 * 1000;
let lastCleanupAt = Date.now();
let redisClient: RedisClientType | undefined;
let redisConnectPromise: Promise<RedisClientType> | undefined;

const isPlainObject = (value: unknown): value is Record<string, unknown> => (
    typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && !(value instanceof Date)
);

const dangerousKeys = new Set(["__proto__", "prototype", "constructor"]);

// Secrets are compared/hashed byte-for-byte; rewriting them would silently
// change a user's password or break a reset token.
const rawValueKeys = new Set([
    "password",
    "currentPassword",
    "newPassword",
    "confirmPassword",
    "token",
    "resetToken",
    "refreshToken",
]);

// Attackers hide "javascript:" as "jav&#x61;script:" or "java&Tab;script:".
// Decode character references first so the patterns below see the real text.
const decodeCharacterReferences = (value: string) => value
    .replace(/&#x([0-9a-f]+);?/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_match, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&(colon|tab|newline);/gi, (_match, name: string) => ({ colon: ":", tab: "\t", newline: "\n" })[name.toLowerCase() as "colon" | "tab" | "newline"]);

// Defense in depth only: the real XSS protection is escaping on output (React
// does this by default; any field rendered with dangerouslySetInnerHTML must
// be sanitized on the frontend, e.g. with DOMPurify).
const stripDangerousHtml = (input: string) => {
    if (!/[<&:]|on\w+\s*=/i.test(input)) {
        return input; // fast path: plain text can't carry markup
    }

    return decodeCharacterReferences(input)
        .replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, "")
        .replace(/<\/?(?:iframe|object|embed|base|meta|link|style|frame|frameset)\b[^>]*>/gi, "")
        // on* handlers after whitespace, "/" (<svg/onload=…>) or a quote.
        .replace(/([\s/"'])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "$1")
        .replace(/(?:java|vb)script\s*:/gi, "")
        .replace(/data\s*:\s*text\/html/gi, "");
};

export const sanitizeValue = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") {
        return key && rawValueKeys.has(key) ? value : stripDangerousHtml(value);
    }

    if (Array.isArray(value)) {
        return value.map((item) => sanitizeValue(item));
    }

    if (isPlainObject(value)) {
        return Object.entries(value).reduce<Record<string, unknown>>((sanitized, [entryKey, item]) => {
            if (!dangerousKeys.has(entryKey)) {
                sanitized[entryKey] = sanitizeValue(item, entryKey);
            }

            return sanitized;
        }, {});
    }

    return value;
};

// Never read X-Forwarded-For directly: any client can set it to a fresh value on
// every request and bypass the limiter. req.ip only honours that header when
// Express "trust proxy" is enabled (TRUST_PROXY=true behind Nginx/cPanel).
const getClientIp = (req: Request) => req.ip || req.socket.remoteAddress || "unknown";

const cleanupRateLimitStore = () => {
    const now = Date.now();

    if (now - lastCleanupAt < cleanupIntervalMs) {
        return;
    }

    for (const [key, record] of rateLimitStore.entries()) {
        if (record.resetAt <= now) {
            rateLimitStore.delete(key);
        }
    }

    lastCleanupAt = now;
};

const redisRetryDelayMs = 30 * 1000;
const redisCommandTimeoutMs = 500;
let redisLastFailureAt = 0;

// Returns a ready Redis client, or undefined so the caller falls back to the
// in-memory limiter. A failed connect is never cached forever: after a short
// cool-down the next request tries again, so a Redis restart can't take the
// whole API down until the Node process is restarted.
const getRedisClient = async (): Promise<RedisClientType | undefined> => {
    if (!config.redis_url) {
        return undefined;
    }

    if (redisClient) {
        // While the client is reconnecting, commands would queue and hang the
        // request; use the memory limiter until it is ready again.
        return redisClient.isReady ? redisClient : undefined;
    }

    if (Date.now() - redisLastFailureAt < redisRetryDelayMs) {
        return undefined;
    }

    if (!redisConnectPromise) {
        let hasConnected = false;
        const client = createClient({
            url: config.redis_url,
            socket: {
                connectTimeout: 2000,
                // node-redis retries forever by default, so connect() never
                // rejects while Redis is down and every request would hang.
                // Give up quickly on the first connect (memory fallback kicks
                // in); once connected, keep reconnecting in the background.
                reconnectStrategy: (retries) => {
                    if (!hasConnected && retries >= 2) {
                        return new Error("Redis unavailable");
                    }

                    return Math.min((retries + 1) * 200, 2000);
                },
            },
        });
        client.on("error", (error) => {
            console.error("Redis rate limiter error", error);
        });

        redisConnectPromise = client.connect()
            .then(() => {
                hasConnected = true;
                redisClient = client as RedisClientType;
                return redisClient;
            })
            .catch((error) => {
                console.error("Redis connect failed, using in-memory rate limiting", error);
                redisLastFailureAt = Date.now();
                redisConnectPromise = undefined;
                void client.destroy?.();
                throw error;
            });
    }

    try {
        return await redisConnectPromise;
    } catch {
        return undefined;
    }
};

const withTimeout = <T>(promise: Promise<T>, ms: number) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Redis command timed out after ${ms}ms`)), ms);
    promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(error); },
    );
});

const incrementRedisRateLimit = async (key: string, windowMs: number) => {
    const client = await getRedisClient();

    if (!client) {
        return undefined;
    }

    try {
        const run = async () => {
            const count = await client.incr(key);
            if (count === 1) {
                await client.pExpire(key, windowMs);
            }

            const ttl = await client.pTTL(key);
            return { count, resetAt: Date.now() + Math.max(ttl, 0) };
        };

        return await withTimeout(run(), redisCommandTimeoutMs);
    } catch (error) {
        // Never fail the request because the limiter's store is unhealthy.
        console.error("Redis rate limit failed, using in-memory fallback", error);
        return undefined;
    }
};

// ---------------------------------------------------------------------------
// Failure counters (per-account login lockout). Same store as the limiter:
// Redis when available, otherwise process memory.
// ---------------------------------------------------------------------------

const readCounter = async (key: string) => {
    const client = await getRedisClient();
    if (client) {
        try {
            const [value, ttl] = await withTimeout(Promise.all([client.get(key), client.pTTL(key)]), redisCommandTimeoutMs);
            return { count: Number(value || 0), resetAt: Date.now() + Math.max(ttl, 0) };
        } catch (error) {
            console.error("Redis counter read failed, using in-memory fallback", error);
        }
    }

    const record = rateLimitStore.get(key);
    return record && record.resetAt > Date.now() ? record : { count: 0, resetAt: Date.now() };
};

const incrementCounter = async (key: string, windowMs: number) => {
    const redisRecord = await incrementRedisRateLimit(key, windowMs);
    if (redisRecord) {
        return redisRecord;
    }

    const now = Date.now();
    const current = rateLimitStore.get(key);
    const record = current && current.resetAt > now ? current : { count: 0, resetAt: now + windowMs };
    record.count += 1;
    rateLimitStore.set(key, record);
    return record;
};

const resetCounter = async (key: string) => {
    rateLimitStore.delete(key);
    const client = await getRedisClient();
    if (client) {
        try {
            await withTimeout(client.del(key), redisCommandTimeoutMs);
        } catch (error) {
            console.error("Redis counter reset failed", error);
        }
    }
};

const loginFailureLimit = 5;
const loginLockWindowMs = 15 * 60 * 1000;
const loginFailureKey = (email: string) => `login-fail:${email.trim().toLowerCase()}`;

// Per-account brute-force guard, on top of the per-IP auth limiter: an
// attacker rotating IPs still gets only 5 guesses per account per 15 min.
// Keyed by email whether or not the account exists, so the lock itself never
// reveals which emails are registered.
export const loginThrottle = {
    async assertNotLocked(email: string) {
        const record = await readCounter(loginFailureKey(email));
        if (record.count >= loginFailureLimit) {
            const minutes = Math.max(1, Math.ceil((record.resetAt - Date.now()) / 60_000));
            throw new AppError(429, `Too many failed login attempts. Try again in ${minutes} minute(s) or reset your password.`);
        }
    },
    async recordFailure(email: string) {
        await incrementCounter(loginFailureKey(email), loginLockWindowMs);
    },
    async reset(email: string) {
        await resetCounter(loginFailureKey(email));
    },
};

export const securityHeaders: RequestHandler =(req, res, next) => {
    const nonce = crypto.randomBytes(16).toString("base64");
    res.locals.cspNonce = nonce;

    res.setHeader("Content-Security-Policy", [
        "default-src 'self'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
        "object-src 'none'",
        "img-src 'self' data: https:",
        `script-src 'self' 'nonce-${nonce}'`,
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self'",
    ].join("; "));
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Origin-Agent-Cluster", "?1");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("X-Download-Options", "noopen");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("X-XSS-Protection", "0");
    res.removeHeader("X-Powered-By");

    next();
};

export const requestSanitizer: RequestHandler = (req, res, next) => {
    if (req.body) {
        req.body = sanitizeValue(req.body);
    }

    if (req.params) {
        req.params = sanitizeValue(req.params) as Request["params"];
    }

    next();
};

export const rateLimiter = (options: {
    windowMs?: number;
    maxRequests?: number;
    keyPrefix?: string;
} = {}): RequestHandler => {
    const windowMs = options.windowMs || defaultWindowMs;
    const maxRequests = options.maxRequests || defaultMaxRequests;
    const keyPrefix = options.keyPrefix || "global";

    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            cleanupRateLimitStore();

            const now = Date.now();
            const key = `${keyPrefix}:${getClientIp(req)}`;
            const redisRecord = await incrementRedisRateLimit(key, windowMs);
            const record = redisRecord || (() => {
                const current = rateLimitStore.get(key);
                const memoryRecord = current && current.resetAt > now
                    ? current
                    : { count: 0, resetAt: now + windowMs };

                memoryRecord.count += 1;
                rateLimitStore.set(key, memoryRecord);

                return memoryRecord;
            })();

            const remaining = Math.max(maxRequests - record.count, 0);
            res.setHeader("RateLimit-Limit", String(maxRequests));
            res.setHeader("RateLimit-Remaining", String(remaining));
            res.setHeader("RateLimit-Reset", String(Math.ceil(record.resetAt / 1000)));

            if (record.count > maxRequests) {
                next(new AppError(429, "Too many requests, please try again later"));
                return;
            }

            next();
        } catch (error) {
            next(error);
        }
    };
};

// Brute-force guard for credential endpoints only (login, register,
// forgot/reset password). /me and /refresh-token are called on every page
// load and must not eat into this budget.
export const authRateLimiter = rateLimiter({
    maxRequests: authMaxRequests,
    keyPrefix: "auth",
});

// Public endpoints that create rows and/or send the admin an email. Each gets
// its own small per-IP budget so one client can't flood orders, reviews or
// the admin inbox. Generous enough for a real customer.
export const publicWriteLimiters = {
    order: rateLimiter({ maxRequests: 10, keyPrefix: "order-create" }),
    review: rateLimiter({ maxRequests: 5, keyPrefix: "review-create" }),
    contact: rateLimiter({ maxRequests: 5, keyPrefix: "contact-submit" }),
    // Called on storefront page loads, so it gets a much larger budget.
    track: rateLimiter({ maxRequests: 200, keyPrefix: "visit-track" }),
};

const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const getRequestOrigin = (req: Request) => {
    const origin = req.headers.origin;
    if (origin && origin !== "null") {
        return origin;
    }

    const referer = req.headers.referer;
    if (referer) {
        try {
            return new URL(referer).origin;
        } catch {
            return "invalid";
        }
    }

    // "null" origin (sandboxed iframe / file://) is never a trusted frontend.
    return origin === "null" ? "null" : undefined;
};

// CSRF protection via Origin verification (OWASP). Auth cookies are sent with
// SameSite=None in production, so a malicious site could submit a form to this
// API with the admin's cookies. Browsers always attach Origin (or Referer) to
// cross-site state-changing requests, so rejecting unknown origins blocks that.
// Requests with neither header come from non-browser clients (curl, server to
// server), which cannot ride a victim's cookies, so they are allowed.
export const csrfProtection: RequestHandler = (req, res, next) => {
    if (!unsafeMethods.has(req.method)) {
        next();
        return;
    }

    const allowedOrigins = getCorsOrigin();

    // No APP_URL configured in development: CORS allows any origin too.
    if (allowedOrigins === true) {
        next();
        return;
    }

    const requestOrigin = getRequestOrigin(req);

    if (!requestOrigin) {
        next();
        return;
    }

    if (Array.isArray(allowedOrigins) && allowedOrigins.includes(requestOrigin)) {
        next();
        return;
    }

    next(new AppError(403, "Forbidden: request origin is not allowed"));
};

export const getCorsOrigin = () => {
    if (!config.app_url) {
        return config.node_env === "production" ? false : true;
    }

    return config.app_url.split(",").map((origin) => origin.trim()).filter(Boolean);
};
