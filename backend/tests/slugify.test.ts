import assert from "node:assert/strict";
import { describe, it } from "node:test";
import slugify from "../src/utility/slugify";
import { normalizeTagNames } from "../src/modules/product/product.validation";

describe("slugify", () => {
    it("keeps English slugs exactly as before", () => {
        assert.equal(slugify("  Magic Mug (11oz)! "), "magic-mug-11oz");
        assert.equal(slugify("Combo Offer -- 2026"), "combo-offer-2026");
    });

    it("keeps Bangla words, including vowel signs and hasanta", () => {
        assert.equal(slugify("ম্যাজিক মগ"), "ম্যাজিক-মগ");
        assert.equal(slugify("কাস্টম ফটো ফ্রেম"), "কাস্টম-ফটো-ফ্রেম");
    });

    it("handles mixed Bangla/English and Bangla digits", () => {
        assert.equal(slugify("Love Card - ভালোবাসার কার্ড ২০২৬"), "love-card-ভালোবাসার-কার্ড-২০২৬");
    });

    it("drops invisible zero-width joiners instead of turning them into dashes", () => {
        assert.equal(slugify("র‍্যাব"), "র্যাব");
    });

    it("gives the same slug for differently composed but identical text", () => {
        assert.equal(slugify("é"), slugify("é"));
    });

    it("returns empty only when there is no letter or digit at all", () => {
        assert.equal(slugify("!!! ---"), "");
    });

    it("caps the length without a trailing dash", () => {
        const slug = slugify("মগ ".repeat(100));
        assert.ok(Array.from(slug).length <= 150);
        assert.ok(!slug.endsWith("-"));
    });
});

describe("Bangla tags", () => {
    it("are kept (they used to be silently dropped)", () => {
        assert.deepEqual(normalizeTagNames(["উপহার", "Gift", "উপহার "]), ["উপহার", "Gift"]);
    });
});
