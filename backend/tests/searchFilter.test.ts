import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSearchFilterQuery } from "../src/modules/search_filter/search_filter.validation";

describe("search-filter boolean query params", () => {
    it('reads "false" as false (it used to become true via z.coerce.boolean)', () => {
        const parsed = parseSearchFilterQuery({ isFeatured: "false", isTrending: "false", isNewArrival: "false", hasDiscount: "false" });
        assert.equal(parsed.isFeatured, false);
        assert.equal(parsed.isTrending, false);
        assert.equal(parsed.isNewArrival, false);
        assert.equal(parsed.hasDiscount, false);
    });

    it('reads "true" and "1" as true', () => {
        assert.equal(parseSearchFilterQuery({ isFeatured: "true" }).isFeatured, true);
        assert.equal(parseSearchFilterQuery({ isFeatured: "1" }).isFeatured, true);
    });

    it("accepts its own output (the route parses the query, then the controller parses it again)", () => {
        const once = parseSearchFilterQuery({ isFeatured: "true", hasDiscount: "false" });
        const twice = parseSearchFilterQuery(once);
        assert.equal(twice.isFeatured, true);
        assert.equal(twice.hasDiscount, false);
    });

    it("leaves an omitted param unset (no filter)", () => {
        assert.equal("isFeatured" in parseSearchFilterQuery({}), false);
    });

    it("rejects a value that is not a boolean with 400", () => {
        assert.throws(() => parseSearchFilterQuery({ isFeatured: "maybe" }), (error: { statusCode?: number }) => error.statusCode === 400);
    });
});
