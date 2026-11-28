import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateUnitPrice, roundMoney, type ActiveCampaign, type PricedProductInput } from "../src/modules/product/product.pricing";

const now = new Date("2026-11-29T06:00:00Z");
const day = 24 * 60 * 60 * 1000;

const product = (overrides: Partial<PricedProductInput> = {}): PricedProductInput => ({
    id: "p1",
    categoryId: "c1",
    price: 1000,
    salePrice: null,
    discountType: null,
    discountValue: null,
    discountStartAt: null,
    discountEndAt: null,
    ...overrides,
});

const campaign = (overrides: Partial<ActiveCampaign> & Pick<ActiveCampaign, "type">): ActiveCampaign => ({
    value: 0 as unknown as ActiveCampaign["value"],
    products: [],
    categories: [],
    ...overrides,
});

describe("roundMoney", () => {
    it("rounds half up without float artefacts", () => {
        assert.equal(roundMoney(1.005), 1.01);
        assert.equal(roundMoney(2.675), 2.68);
        assert.equal(roundMoney(10), 10);
    });
});

describe("calculateUnitPrice", () => {
    it("uses the list price when nothing applies", () => {
        assert.equal(calculateUnitPrice(product(), [], now), 1000);
    });

    it("picks the lowest of sale price, own discount and campaigns (no stacking)", () => {
        const p = product({ salePrice: 900, discountType: "PERCENTAGE", discountValue: 20 });
        const campaigns = [campaign({ type: "FIXED", value: 150 as never, categories: [{ categoryId: "c1" }] })];
        assert.equal(calculateUnitPrice(p, campaigns, now), 800);
    });

    it("ignores the product's own discount outside its date window", () => {
        const expired = product({
            discountType: "FIXED",
            discountValue: 300,
            discountStartAt: new Date(now.getTime() - 3 * day),
            discountEndAt: new Date(now.getTime() - day),
        });
        assert.equal(calculateUnitPrice(expired, [], now), 1000);
    });

    it("applies a campaign targeting the category", () => {
        const campaigns = [campaign({ type: "PERCENTAGE", value: 10 as never, categories: [{ categoryId: "c1" }] })];
        assert.equal(calculateUnitPrice(product(), campaigns, now), 900);
    });

    it("never prices an item at 0: an oversized discount is skipped", () => {
        const cheap = product({ price: 300 });
        const campaigns = [campaign({ type: "FIXED", value: 500 as never, categories: [{ categoryId: "c1" }] })];
        assert.equal(calculateUnitPrice(cheap, campaigns, now), 300);
    });
});
