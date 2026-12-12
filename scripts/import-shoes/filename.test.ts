import { describe, expect, it } from "vitest";
import { looksLikeProductName, parseProductName, parseSize } from "./filename";

const ok = (name: string) => {
  const r = parseProductName(name);
  if (!r.ok) throw new Error(`${name}: ${r.errors.join("; ")}`);
  return r.value;
};
const errors = (name: string) => {
  const r = parseProductName(name);
  if (r.ok) throw new Error(`${name} should be invalid`);
  return r.errors.join(" ");
};

describe("the examples in the brief", () => {
  it.each([
    ["PUMA - Rebound V6 Low - u - p - 50 - 43.jpg", { brand: "PUMA", model: "Rebound V6 Low", department: "unisex", condition: "premium", percent: 50, size: 43 }],
    ["NIKE - Air Max 90 - m - p+ - 65 - 41-5.jpg", { brand: "NIKE", model: "Air Max 90", department: "men", condition: "premium-plus", percent: 65, size: 41.5 }],
    ["NIKE - Air Force 1 - m - p+ - 80 - 42-5.jpg", { brand: "NIKE", model: "Air Force 1", department: "men", condition: "premium-plus", percent: 80, size: 42.5 }],
    ["ADIDAS - Ultraboost 22 - f - e - 60 - 38-5.jpg", { brand: "ADIDAS", model: "Ultraboost 22", department: "women", condition: "excellent", percent: 60, size: 38.5 }],
    ["NEW BALANCE - 574 Classic - u - vg - 40 - 41.jpg", { brand: "NEW BALANCE", model: "574 Classic", department: "unisex", condition: "very-good", percent: 40, size: 41 }],
    ["ASICS - GEL-KAYANO 30 - m - g - 30 - 44-5.jpg", { brand: "ASICS", model: "GEL-KAYANO 30", department: "men", condition: "good", percent: 30, size: 44.5 }],
  ])("%s", (name, expected) => {
    expect(ok(name)).toMatchObject(expected);
  });
});

describe("this batch's names", () => {
  it("parses the decimal half size and long names", () => {
    expect(ok("Jordan - Eclipse in Black White - m - vg - 30 - 44.5.jpg")).toMatchObject({ brand: "Jordan", model: "Eclipse in Black White", size: 44.5, condition: "very-good" });
    expect(ok("Tommy Hilfiger - TS Pro 2 - f - p+ - 85 - 37-5.jpg")).toMatchObject({ brand: "Tommy Hilfiger", model: "TS Pro 2", size: 37.5, condition: "premium-plus", department: "women" });
    expect(ok("Skechers - Court Classics Sport Court 92 - u - p - 50 - 41.jpg")).toMatchObject({ model: "Court Classics Sport Court 92", percent: 50 });
  });

  it("rejects a name whose condition and percentage are swapped, and says so", () => {
    const message = errors("ASICS - GEL CONTEND 7 - f - 35 - vg - 39.jpg");
    expect(message).toMatch(/Condition "35"/);
    expect(message).toMatch(/look swapped/);
  });
});

describe("tolerance", () => {
  it("ignores case in the codes and extra spaces around separators", () => {
    expect(ok("Nike  -   Zoom 2K -F- VG -  55 - 41.JPG")).toMatchObject({ brand: "Nike", model: "Zoom 2K", department: "women", condition: "very-good", percent: 55 });
    expect(ok("Nike - Zoom - M - P+ - 55 - 41.jpeg").condition).toBe("premium-plus");
    expect(ok("Nike - Zoom - m - p + - 55 - 41.png").condition).toBe("premium-plus");
  });

  it("keeps hyphens, numbers and capitals inside names, and reads the codes from the right", () => {
    expect(ok("Onitsuka Tiger - Mexico 66 - Slip-On - u - e - 70 - 40.webp")).toMatchObject({ brand: "Onitsuka Tiger", model: "Mexico 66 - Slip-On", percent: 70, size: 40 });
    expect(ok("Brand-X - SL-72 OG - m - g - 25 - 42-5.jpg")).toMatchObject({ brand: "Brand-X", model: "SL-72 OG", size: 42.5 });
  });

  it("accepts en dashes as separators and a % sign", () => {
    expect(ok("PUMA – Suede – u – p – 50% – 43.jpg")).toMatchObject({ model: "Suede", percent: 50 });
  });

  it("warns (not fails) when the shoe name repeats the brand, or the size is a child's", () => {
    const r = parseProductName("Nike - Nike Zoom - f - g - 40 - 33.jpg");
    expect(r.ok).toBe(true);
    const warnings = r.ok ? r.warnings.join(" ") : "";
    expect(warnings).toMatch(/starts with the brand/);
    expect(warnings).toMatch(/children's size/);
  });
});

describe("refusals", () => {
  it.each([
    ["PUMA - Rebound - u - p - 101 - 43.jpg", /above 100/],
    ["PUMA - Rebound - u - p - -5 - 43.jpg", /Expected 6 parts|isn't a number|empty/],
    ["PUMA - Rebound - u - p - 50.5 - 43.jpg", /whole number/],
    ["PUMA - Rebound - x - p - 50 - 43.jpg", /Gender "x"/],
    ["PUMA - Rebound - u - vgg - 50 - 43.jpg", /Condition "vgg"/],
    ["PUMA - Rebound - u - p - 50 - 43-7.jpg", /EU size "43-7"/],
    ["PUMA - Rebound - u - p - 50 - 51.jpg", /outside EU 15-50/],
    ["PUMA - Rebound - u - p - 50.jpg", /Expected 6 parts/],
  ])("%s", (name, pattern) => {
    expect(errors(name)).toMatch(pattern);
  });

  it("accepts 0 and 100", () => {
    expect(ok("PUMA - Rebound - u - p - 0 - 43.jpg").percent).toBe(0);
    expect(ok("PUMA - Rebound - u - p - 100 - 43.jpg").percent).toBe(100);
  });
});

describe("helpers", () => {
  it("tells product-information names from camera names", () => {
    expect(looksLikeProductName("20261206_115826.jpg")).toBe(false);
    expect(looksLikeProductName("IMG-20261206-WA0001.jpg")).toBe(false);
    expect(looksLikeProductName("PUMA - Rebound V6 Low - u - p - 50 - 43.jpg")).toBe(true);
  });

  it("reads whole and half sizes without rounding", () => {
    expect([parseSize("41"), parseSize("41-5"), parseSize("41.5"), parseSize("41,5"), parseSize("41.0"), parseSize("415")]).toEqual([41, 41.5, 41.5, 41.5, 41, null]);
  });
});
