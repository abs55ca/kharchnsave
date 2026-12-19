import { describe, expect, it } from "vitest";
import { findGradeConflicts, missingWearNotes, shopDescription } from "./grade-copy";

describe("one canonical grade", () => {
  const imported = "Pre-loved Nike Air Zoom Structure 25, men's, in EU 42. Condition: Very Good. The photos show this exact pair.";

  it("leaves the importer's templated grade sentence out of the shop's description", () => {
    expect(shopDescription(imported)).toBe("Pre-loved Nike Air Zoom Structure 25, men's, in EU 42. The photos show this exact pair.");
    expect(shopDescription("Condition: Premium+. Lovely pair.")).toBe("Lovely pair.");
  });

  it("keeps genuine seller copy as written", () => {
    const text = "Worn twice. Small scuff on the left toe; the soles are in excellent condition.";
    expect(shopDescription(text)).toBe(text);
  });

  it("flags copy naming a different grade for staff (the Structure 25 case)", () => {
    expect(findGradeConflicts({ condition: "excellent", description: imported, conditionNotes: [] })).toEqual([
      { field: "description", says: "Condition: Very Good", grade: "Excellent" },
    ]);
    expect(
      findGradeConflicts({ condition: "good", description: "", conditionNotes: ["Overall very good condition"] }),
    ).toEqual([{ field: "condition notes", says: "very good condition", grade: "Good" }]);
  });

  it("doesn't flag copy that agrees, or ordinary words", () => {
    expect(findGradeConflicts({ condition: "very-good", description: imported, conditionNotes: [] })).toEqual([]);
    expect(findGradeConflicts({ condition: "good", description: "Good grip, premium leather.", conditionNotes: [] })).toEqual([]);
    expect(findGradeConflicts({ condition: "premium-plus", description: "Condition: Premium+.", conditionNotes: [] })).toEqual([]);
  });

  it("finds pre-loved pairs without wear notes", () => {
    expect(missingWearNotes({ status: "preloved", conditionNotes: [] })).toBe(true);
    expect(missingWearNotes({ status: "preloved", conditionNotes: ["  "] })).toBe(true);
    expect(missingWearNotes({ status: "preloved", conditionNotes: ["Crease on the toe box"] })).toBe(false);
    expect(missingWearNotes({ status: "new", conditionNotes: [] })).toBe(false);
  });
});
