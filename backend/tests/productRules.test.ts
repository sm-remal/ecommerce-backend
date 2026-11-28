import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    assertProductPricingRules,
    buildProductPricingState,
    normalizeProductImages,
    normalizeSpecifications,
    normalizeTagNames,
    validateProductPayload,
} from "../src/modules/product/product.validation";
import { validateDiscountPayload } from "../src/modules/discount/discount.validation";

const stored = {
    price: 1000,
    salePrice: null,
    discountType: "PERCENTAGE" as const,
    discountValue: 10,
    discountStartAt: null,
    discountEndAt: null,
};

const basePayload = { name: "Mug", sku: "MUG-1", categoryId: "c1", price: 100 };

describe("product stock validation", () => {
    for (const stock of [-5, 2.5, "abc"]) {
        it(`rejects stock=${JSON.stringify(stock)}`, () => {
            assert.throws(() => validateProductPayload({ ...basePayload, stock } as never), /whole number/);
        });
    }

    it("accepts a whole non-negative stock", () => {
        assert.doesNotThrow(() => validateProductPayload({ ...basePayload, stock: 10 } as never));
    });
});

describe("product pricing rules (merged with the stored row)", () => {
    it("rejects PATCH {discountValue: 150} on a stored PERCENTAGE discount", () => {
        assert.throws(() => assertProductPricingRules(buildProductPricingState({ discountValue: 150 } as never, stored)), /less than 100/);
    });

    it("rejects a FIXED discount larger than the price", () => {
        assert.throws(() => assertProductPricingRules(buildProductPricingState({ discountType: "FIXED", discountValue: 5000 } as never, stored)));
    });

    it("rejects a sale price above the regular price", () => {
        assert.throws(() => assertProductPricingRules(buildProductPricingState({ salePrice: 1200 } as never, stored)));
    });

    it("rejects an end date before the start date", () => {
        assert.throws(() => assertProductPricingRules(buildProductPricingState({ discountStartAt: "2026-12-10", discountEndAt: "2026-12-01" } as never, stored)));
    });

    it("accepts a valid change", () => {
        assert.doesNotThrow(() => assertProductPricingRules(buildProductPricingState({ discountValue: 25 } as never, stored)));
    });
});

describe("campaign discount validation", () => {
    const valid = { name: "Eid", type: "PERCENTAGE", value: 30, startDate: "2026-12-01", endDate: "2026-12-10" };

    it("rejects 100% off", () => {
        assert.throws(() => validateDiscountPayload({ ...valid, value: 100 } as never));
    });

    it("accepts a normal campaign", () => {
        assert.doesNotThrow(() => validateDiscountPayload(valid as never));
    });
});

describe("tags, thumbnails, specifications", () => {
    it("dedupes tags by slug and drops empty ones", () => {
        assert.deepEqual(normalizeTagNames(["Gift", "gift", " GIFT ", "Mug", "!!!"]), ["Gift", "Mug"]);
    });

    it("keeps exactly one thumbnail", () => {
        const images = normalizeProductImages([{ url: "a", isThumbnail: true }, { url: "b", isThumbnail: true }, { url: "c" }] as never);
        assert.deepEqual(images.map((image) => image.isThumbnail), [true, false, false]);
    });

    it("defaults the first image to thumbnail", () => {
        const images = normalizeProductImages([{ url: "a" }, { url: "b" }] as never);
        assert.deepEqual(images.map((image) => image.isThumbnail), [true, false]);
    });

    it("trims specifications and rejects empty rows", () => {
        assert.deepEqual(normalizeSpecifications([{ label: " Size ", value: " 11oz " }]), [{ label: "Size", value: "11oz" }]);
        assert.throws(() => normalizeSpecifications([{ label: "Size", value: "" }]));
    });
});
