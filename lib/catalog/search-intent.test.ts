import { describe, expect, it } from "vitest";
import { parseSearchIntent } from "./search-intent";

const BRANDS = ["Nike", "Salomon", "New Balance", "adidas", "Unbranded"];
const parse = (q: string) => parseSearchIntent(q, BRANDS);

describe("parseSearchIntent: sizes typed into search", () => {
  it("reads a brand plus a size as the brand and exact size filters", () => {
    expect(parse("Nike 42")).toMatchObject({ text: "", sizes: [42], brand: "nike" });
    expect(parse("Salomon 37.5")).toMatchObject({ text: "", sizes: [37.5], brand: "salomon" });
    expect(parse("new balance 44")).toMatchObject({ text: "", sizes: [44], brand: "new-balance" });
  });

  it("reads explicit EU sizes, with or without a space", () => {
    expect(parse("nike EU 42")).toMatchObject({ text: "", sizes: [42], brand: "nike" });
    expect(parse("EU 42.5")).toMatchObject({ text: "", sizes: [42.5], brand: null });
    expect(parse("eu42")).toMatchObject({ sizes: [42] });
    expect(parse("size 40")).toMatchObject({ sizes: [40] });
    expect(parse("42 EU")).toMatchObject({ sizes: [42] });
    expect(parse("EU 42,5")).toMatchObject({ sizes: [42.5] });
  });

  it("never turns a half size into a whole one", () => {
    expect(parse("EU 42.5").sizes).toEqual([42.5]);
    expect(parse("EU 42.5").sizes).not.toContain(42);
  });

  it("keeps model numbers as text", () => {
    expect(parse("Air Max 90")).toMatchObject({ text: "Air Max 90", sizes: [], brand: null });
    expect(parse("Structure 25")).toMatchObject({ text: "Structure 25", sizes: [] });
    expect(parse("574")).toMatchObject({ text: "574", sizes: [] });
  });

  it("takes only the explicit size from a full model search", () => {
    expect(parse("Nike Air Zoom Structure 25 EU 42")).toMatchObject({
      text: "nike air zoom structure 25",
      sizes: [42],
      brand: null,
    });
  });

  it("keeps ambiguous searches as text and suggests the size", () => {
    expect(parse("Running 42")).toMatchObject({ text: "Running 42", sizes: [], suggestedSize: 42, suggestionText: "running" });
    expect(parse("Structure 25")).toMatchObject({ suggestedSize: 25, suggestionText: "structure" });
  });

  it("reads a size on its own as a size", () => {
    expect(parse("42")).toMatchObject({ text: "", sizes: [42] });
    expect(parse("38.5 shoes")).toMatchObject({ sizes: [38.5] });
  });

  it("ignores numbers that can't be sizes and the Unbranded label", () => {
    expect(parse("Nike 9")).toMatchObject({ text: "Nike 9", sizes: [] });
    expect(parse("Unbranded 42")).toMatchObject({ sizes: [], suggestedSize: 42 });
  });

  it("leaves plain text searches alone", () => {
    expect(parse("  white sneakers ")).toEqual({ text: "white sneakers", sizes: [], brand: null, suggestedSize: null, suggestionText: "" });
  });
});
