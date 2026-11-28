// End-to-end tests against a real MySQL database and the real Express app.
//
//   TEST_DATABASE_URL="mysql://user:pass@localhost:3306/perfect_gifts_test" npm run test:integration
//
// The database is DROPPED and re-created from the migrations on every run, so
// the URL must point at a database whose name ends in "_test". Without
// TEST_DATABASE_URL the suite is skipped (unit tests still run via npm test).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const skipReason = !testDatabaseUrl
    ? "TEST_DATABASE_URL is not set"
    : !new URL(testDatabaseUrl).pathname.endsWith("_test")
        ? "TEST_DATABASE_URL must point at a database whose name ends in _test (it gets wiped)"
        : undefined;

if (skipReason) {
    console.warn(`Integration tests skipped: ${skipReason}`);
}

if (testDatabaseUrl && !skipReason) {
    Object.assign(process.env, {
        NODE_ENV: "test",
        DATABASE_URL: testDatabaseUrl,
        APP_URL: "",
        REDIS_URL: "",
        SMTP_HOST: "",
        JWT_ACCESS_SECRETE: process.env.JWT_ACCESS_SECRETE || "integration-access-secret-at-least-32-chars",
        JWT_REFRESH_SECRETE: process.env.JWT_REFRESH_SECRETE || "integration-refresh-secret-at-least-32-chars",
    });
}

describe("API integration (real MySQL)", { skip: skipReason }, () => {
    let server: Server;
    let base = "";
    let adminCookie = "";
    let prisma: typeof import("../../src/lib/prisma").prisma;

    const api = async (method: string, path: string, body?: unknown, cookie = "") => {
        const response = await fetch(base + path, {
            method,
            headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const json = await response.json().catch(() => undefined) as any;
        return { status: response.status, body: json, headers: response.headers };
    };

    const login = async (email: string, password: string) => {
        const response = await api("POST", "/api/v1/auth/login", { email, password });
        const cookie = response.headers.getSetCookie()
            .map((value) => value.split(";")[0])
            .filter((value) => value && !value.endsWith("="))
            .join("; ");
        return { ...response, cookie };
    };

    before(async () => {
        // Fresh schema from the migrations: this is also the migration test.
        execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "reset", "--force"], {
            env: { ...process.env, DATABASE_URL: testDatabaseUrl },
            stdio: "pipe",
        });

        ({ prisma } = await import("../../src/lib/prisma"));
        const bcrypt = (await import("bcrypt")).default;
        await prisma.user.create({
            data: {
                name: "Admin",
                email: "admin@test.local",
                password: await bcrypt.hash("Admin12345", 10),
                type: "ADMIN",
            },
        });

        const app = (await import("../../src/app")).default;
        await new Promise<void>((resolve) => {
            server = app.listen(0, () => resolve());
        });
        base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

        const result = await login("admin@test.local", "Admin12345");
        assert.equal(result.status, 200);
        adminCookie = result.cookie;
    });

    after(async () => {
        // If setup failed before listen(), there is no server: don't wait for
        // a close callback that would never fire (the run would hang).
        if (server) {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        await prisma?.$disconnect();
    });

    let categoryId = "";
    let productId = "";
    let productSlug = "";

    it("creates a category and a product with a Bangla name", async () => {
        const category = await api("POST", "/api/v1/categories", { name: "মগ", status: "ACTIVE" }, adminCookie);
        assert.equal(category.status, 201, JSON.stringify(category.body));
        categoryId = category.body.data.id;
        assert.equal(category.body.data.slug, "মগ");

        const product = await api("POST", "/api/v1/products", {
            name: "ম্যাজিক মগ",
            sku: "MUG-001",
            categoryId,
            price: 500,
            salePrice: 450,
            stock: 2,
            status: "PUBLISHED",
            specifications: [{ label: "Size", value: "11oz" }],
        }, adminCookie);
        assert.equal(product.status, 201, JSON.stringify(product.body));
        productId = product.body.data.id;
        productSlug = product.body.data.slug;
        assert.equal(productSlug, "ম্যাজিক-মগ");
    });

    it("serves the public product with finalPrice and without costPrice", async () => {
        const response = await api("GET", `/api/v1/products/slug/${encodeURIComponent(productSlug)}`);
        assert.equal(response.status, 200);
        assert.equal(response.body.data.finalPrice, 450);
        assert.equal("costPrice" in response.body.data, false);
        assert.deepEqual(response.body.data.specifications, [{ label: "Size", value: "11oz" }]);
    });

    it("counts a view without touching updatedAt", async () => {
        const before = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { updatedAt: true, viewCount: true } });
        const { ProductService } = await import("../../src/modules/product/product.service");
        await ProductService.incrementViewCount(productId);
        const after = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { updatedAt: true, viewCount: true } });
        assert.equal(after.viewCount, before.viewCount + 1);
        assert.equal(after.updatedAt.getTime(), before.updatedAt.getTime());
    });

    it("keeps the slug on rename and redirects an explicitly changed slug", async () => {
        const renamed = await api("PATCH", `/api/v1/products/${productId}`, { name: "স্পেশাল ম্যাজিক মগ" }, adminCookie);
        assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
        assert.equal(renamed.body.data.slug, productSlug);

        const changed = await api("PATCH", `/api/v1/products/${productId}`, { slug: "special-magic-mug" }, adminCookie);
        assert.equal(changed.body.data.slug, "special-magic-mug");

        const viaOldSlug = await api("GET", `/api/v1/products/slug/${encodeURIComponent(productSlug)}`);
        assert.equal(viaOldSlug.status, 200);
        assert.equal(viaOldSlug.body.data.slug, "special-magic-mug");
    });

    it("filters by the discounted price, not the list price", async () => {
        const response = await api("GET", "/api/v1/search-filter/products?maxPrice=460");
        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.deepEqual(response.body.data.items.map((item: { id: string }) => item.id), [productId]);
    });

    let orderId = "";

    it("prices a public order on the server and checks stock", async () => {
        const tooMany = await api("POST", "/api/v1/orders", {
            customerName: "রহিম", phone: "01700000000", address: "টঙ্গী", channel: "WHATSAPP",
            items: [{ productId, quantity: 3 }],
        });
        assert.equal(tooMany.status, 400);

        const order = await api("POST", "/api/v1/orders", {
            customerName: "রহিম", phone: "01700000000", address: "টঙ্গী", channel: "WHATSAPP",
            items: [{ productId, quantity: 2, unitPrice: 1 }],
        });
        assert.equal(order.status, 201, JSON.stringify(order.body));
        assert.equal(order.body.data.estimatedTotal, 900);
        orderId = order.body.data.id;
    });

    it("enforces the order status workflow", async () => {
        const skip = await api("PATCH", `/api/v1/orders/${orderId}/status`, { status: "COMPLETED" }, adminCookie);
        assert.equal(skip.status, 409);

        const confirm = await api("PATCH", `/api/v1/orders/${orderId}/status`, { status: "CONFIRMED" }, adminCookie);
        assert.equal(confirm.status, 200);

        const remove = await api("DELETE", `/api/v1/orders/${orderId}`, undefined, adminCookie);
        assert.equal(remove.status, 409);
    });

    it("counts only real sales as revenue, in Dhaka time (raw SQL)", async () => {
        // A second order that gets cancelled must not count.
        const cancelled = await api("POST", "/api/v1/orders", {
            customerName: "করিম", phone: "01800000000", address: "ঢাকা", channel: "MESSENGER",
            items: [{ productId, quantity: 1 }],
        });
        await api("PATCH", `/api/v1/orders/${cancelled.body.data.id}/status`, { status: "CANCELLED" }, adminCookie);

        const dashboard = await api("GET", "/api/v1/dashboard/overview", undefined, adminCookie);
        assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
        assert.equal(dashboard.body.data.cards.totalRevenue.value, 900);
        assert.equal(dashboard.body.data.salesSnapshot.todayRevenue, 900);

        const { businessDateKey } = await import("../../src/utility/businessTime");
        const sales = await api("GET", "/api/v1/analytics/sales", undefined, adminCookie);
        assert.equal(sales.status, 200, JSON.stringify(sales.body));
        assert.deepEqual(sales.body.data.dailyRevenue, [{ date: businessDateKey(new Date()), orders: 1, revenue: 900 }]);
    });

    it("tracks unique visitors per day (raw SQL)", async () => {
        for (const visitorId of ["visitor-aaaa-1111", "visitor-aaaa-1111", "visitor-bbbb-2222"]) {
            const response = await api("POST", "/api/v1/analytics/track", { visitorId });
            assert.equal(response.status, 204);
        }

        const dashboard = await api("GET", "/api/v1/dashboard/overview", undefined, adminCookie);
        assert.equal(dashboard.body.data.cards.todayVisitors.value, 2);
        assert.equal(dashboard.body.data.cards.monthlyVisitors.value, 2);
    });

    it("applies concurrent inventory adjustments without losing any (row lock)", async () => {
        const product = await api("POST", "/api/v1/products", {
            name: "Photo Frame", sku: "FRAME-001", categoryId, price: 800, stock: 20, status: "PUBLISHED",
        }, adminCookie);
        const frameId = product.body.data.id;

        const results = await Promise.all(Array.from({ length: 10 }, () => (
            api("PATCH", `/api/v1/inventories/product/${frameId}/adjust`, { type: "DECREASE", quantity: 1 }, adminCookie)
        )));
        assert.deepEqual([...new Set(results.map((result) => result.status))], [200]);

        const after = await prisma.product.findUniqueOrThrow({ where: { id: frameId }, select: { stock: true } });
        assert.equal(after.stock, 10);
    });

    it("keeps COMING_SOON when stock changes", async () => {
        const product = await api("POST", "/api/v1/products", {
            name: "Magic Mirror", sku: "MIRROR-001", categoryId, price: 1500, stock: 0, stockStatus: "COMING_SOON", status: "PUBLISHED",
        }, adminCookie);
        const mirrorId = product.body.data.id;

        await api("PATCH", `/api/v1/inventories/product/${mirrorId}/adjust`, { type: "INCREASE", quantity: 5 }, adminCookie);
        const after = await prisma.product.findUniqueOrThrow({ where: { id: mirrorId }, select: { stock: true, stockStatus: true } });
        assert.equal(after.stock, 5);
        assert.equal(after.stockStatus, "COMING_SOON");
    });

    it("locks an account after 5 wrong passwords, even with the right one", async () => {
        const bcrypt = (await import("bcrypt")).default;
        await prisma.user.create({
            data: { name: "Customer", email: "customer@test.local", password: await bcrypt.hash("Correct123", 10) },
        });

        const { loginThrottle } = await import("../../src/middleware/security");
        for (let attempt = 0; attempt < 5; attempt += 1) {
            await loginThrottle.recordFailure("customer@test.local");
        }

        const locked = await login("customer@test.local", "Correct123");
        assert.equal(locked.status, 429);

        await loginThrottle.reset("customer@test.local");
        const ok = await login("customer@test.local", "Correct123");
        assert.equal(ok.status, 200);
    });
});
