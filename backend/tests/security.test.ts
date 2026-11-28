import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Request, Response } from "express";
import { csrfProtection, sanitizeValue } from "../src/middleware/security";
import { createReviewSchema } from "../src/modules/review/review.validation";
import { assertStatusTransition } from "../src/modules/order/order.service";

const runCsrf = (method: string, headers: Record<string, string>) => new Promise<number | "allowed">((resolve) => {
    csrfProtection(
        { method, headers } as unknown as Request,
        {} as Response,
        (error?: unknown) => resolve(error ? (error as { statusCode: number }).statusCode : "allowed"),
    );
});

describe("CSRF origin check (APP_URL = shop + admin)", () => {
    it("allows GET from anywhere", async () => {
        assert.equal(await runCsrf("GET", { origin: "https://evil.example" }), "allowed");
    });

    it("allows writes from the configured frontends", async () => {
        assert.equal(await runCsrf("POST", { origin: "https://shop.example.com" }), "allowed");
        assert.equal(await runCsrf("PATCH", { referer: "https://admin.example.com/products/1" }), "allowed");
    });

    it("blocks writes from other origins and from the null origin", async () => {
        assert.equal(await runCsrf("POST", { origin: "https://evil.example" }), 403);
        assert.equal(await runCsrf("DELETE", { referer: "https://evil.example/page" }), 403);
        assert.equal(await runCsrf("POST", { origin: "null" }), 403);
    });

    it("allows non-browser clients without Origin/Referer", async () => {
        assert.equal(await runCsrf("POST", {}), "allowed");
    });
});

describe("request sanitizer", () => {
    it("removes script tags, event handlers and javascript: URLs", () => {
        assert.equal(sanitizeValue("hi<script>alert(1)</script>"), "hi");
        assert.equal(sanitizeValue('<img src=x onerror="alert(1)">'), "<img src=x >");
        assert.equal(sanitizeValue("<svg/onload=alert(1)>"), "<svg/>");
        assert.equal(sanitizeValue('<a href="jav&#x61;script:alert(1)">x</a>'), '<a href="alert(1)">x</a>');
    });

    it("never rewrites passwords or tokens", () => {
        const body = { password: 'p@ss" onclick="x', token: "abc<script>" };
        assert.deepEqual(sanitizeValue(body), body);
    });

    it("drops prototype-pollution keys", () => {
        const parsed = JSON.parse('{"__proto__": {"admin": true}, "name": "ok"}');
        assert.deepEqual(sanitizeValue(parsed), { name: "ok" });
    });

    it("leaves plain text untouched", () => {
        assert.equal(sanitizeValue("Magic Mug, 11oz — 350৳"), "Magic Mug, 11oz — 350৳");
    });
});

describe("public review payload", () => {
    it("strips a client-sent status so reviews can't self-approve", () => {
        const parsed = createReviewSchema.parse({ productId: "p", customerName: "X", rating: 5, status: true });
        assert.equal("status" in parsed, false);
    });
});

describe("order status workflow", () => {
    it("allows the normal forward path and cancelling", () => {
        assert.doesNotThrow(() => assertStatusTransition("PENDING", "CONFIRMED"));
        assert.doesNotThrow(() => assertStatusTransition("PROCESSING", "COMPLETED"));
        assert.doesNotThrow(() => assertStatusTransition("CONFIRMED", "CANCELLED"));
        assert.doesNotThrow(() => assertStatusTransition("CANCELLED", "PENDING"));
    });

    it("blocks moving a completed order or skipping steps", () => {
        assert.throws(() => assertStatusTransition("COMPLETED", "PENDING"), /can no longer change/);
        assert.throws(() => assertStatusTransition("PENDING", "COMPLETED"));
    });
});
