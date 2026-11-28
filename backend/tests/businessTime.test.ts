import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    buildBusinessDateRange,
    businessDateKey,
    startOfBusinessDay,
    startOfBusinessMonth,
} from "../src/utility/businessTime";

describe("business (Dhaka, UTC+6) time", () => {
    it("puts 02:30 Dhaka time on the local calendar day", () => {
        const at = new Date("2026-11-28T20:30:00Z"); // 29 Nov 02:30 in Dhaka
        assert.equal(businessDateKey(at), "2026-11-29");
        assert.equal(startOfBusinessDay(at).toISOString(), "2026-11-28T18:00:00.000Z");
    });

    it("starts the month at Dhaka midnight on the 1st", () => {
        assert.equal(startOfBusinessMonth(new Date("2026-11-15T10:00:00Z")).toISOString(), "2026-10-31T18:00:00.000Z");
    });

    it("treats the end date as inclusive (whole day)", () => {
        const range = buildBusinessDateRange("2026-11-29", "2026-11-29");
        assert.equal(range.gte?.toISOString(), "2026-11-28T18:00:00.000Z");
        assert.equal(range.lt?.toISOString(), "2026-11-29T18:00:00.000Z");
    });

    it("returns an empty range when no dates are given", () => {
        assert.deepEqual(buildBusinessDateRange(), {});
    });
});
