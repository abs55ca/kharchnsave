import { describe, expect, it } from "vitest";
import type { Product } from "@/lib/catalog/types";
import { AFFILIATE_TOKEN_PATTERN, affiliatePercentToBp, affiliatePrice, sizesInStock, whatsappText } from "./links";

const v = (size: number, stock: number) => ({ sku: `X-${size}`, size, stock }) as Product["variants"][number];

describe("affiliate links", () => {
  it("reads the discount as a percentage from 0 to 90", () => {
    expect(affiliatePercentToBp("25")).toBe(2500);
    expect(affiliatePercentToBp(" 12.5% ")).toBe(1250);
    expect(affiliatePercentToBp("0")).toBe(0);
    expect(affiliatePercentToBp("90")).toBe(9000);
    expect(affiliatePercentToBp("90.01")).toBeNull();
    expect(affiliatePercentToBp("-5")).toBeNull();
    expect(affiliatePercentToBp("abc")).toBeNull();
    expect(affiliatePercentToBp("")).toBeNull();
  });

  it("works out the affiliate's price to the nearest rupee", () => {
    expect(affiliatePrice(4339, 2500)).toBe(3254);
    expect(affiliatePrice(12995, 2500)).toBe(9746);
    expect(affiliatePrice(5000, 0)).toBe(5000);
    expect(affiliatePrice(5000, 9000)).toBe(500);
  });

  it("knows a token when it sees one", () => {
    expect(AFFILIATE_TOKEN_PATTERN.test("a".repeat(64))).toBe(true);
    expect(AFFILIATE_TOKEN_PATTERN.test("A".repeat(64))).toBe(false);
    expect(AFFILIATE_TOKEN_PATTERN.test("a".repeat(63))).toBe(false);
  });

  it("writes brand and name, condition and size for WhatsApp, without a price", () => {
    expect(whatsappText({ brand: "ASICS", name: "GEL CUMULUS 24", condition: "very-good", variants: [v(42.5, 1)] })).toBe(
      "ASICS GEL CUMULUS 24\nCondition: Very Good\nSize: EU 42.5",
    );
    expect(whatsappText({ brand: "Unbranded", name: "Red Mesh Runner", condition: "good", variants: [v(40, 1)] })).toBe(
      "Red Mesh Runner\nCondition: Good\nSize: EU 40",
    );
  });

  it("lists only the sizes still in stock", () => {
    const product = { brand: "Nike", name: "Kids Runner", condition: "new" as const, variants: [v(31, 2), v(30, 1), v(32, 0)] };
    expect(sizesInStock(product)).toEqual([30, 31]);
    expect(whatsappText(product)).toBe("Nike Kids Runner\nCondition: New\nSizes: EU 30, 31");
  });
});
