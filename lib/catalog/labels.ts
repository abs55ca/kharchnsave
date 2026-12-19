import type { Condition, Department, ItemStatus, Style } from "./types";

export const DEPARTMENTS: Record<
  Department,
  { label: string; possessive: string; title: string; href: string }
> = {
  men: {
    label: "Men",
    possessive: "Men's",
    title: "Men's Pre-Loved Shoes",
    href: "/shop?category=men",
  },
  women: {
    label: "Women",
    possessive: "Women's",
    title: "Women's Pre-Loved Shoes",
    href: "/shop?category=women",
  },
  unisex: {
    label: "Unisex",
    possessive: "Unisex",
    title: "Men's and Women's Pre-Loved Shoes",
    href: "/shop?category=men&category=women",
  },
  kids: {
    label: "Kids",
    possessive: "Kids'",
    title: "Kids' New Shoes",
    href: "/shop?category=kids",
  },
};

/** The shopping sections (menus, tabs and the Category filter). Unisex pairs appear in men and women. */
export const DEPARTMENT_ORDER: ("men" | "women" | "kids")[] = ["men", "women", "kids"];

/** Every department a product can have (admin form, database values). */
export const PRODUCT_DEPARTMENTS: Department[] = ["men", "women", "unisex", "kids"];

/** Whether a product of `department` is listed in the shopping section `section`. */
export function inDepartment(department: Department, section: Department) {
  return department === section || (department === "unisex" && (section === "men" || section === "women"));
}

export const STYLE_LABELS: Record<Style, string> = {
  sneakers: "Sneakers",
  running: "Running",
  casual: "Casual",
  formal: "Formal",
  heels: "Heels",
  boots: "Boots",
  sandals: "Sandals",
};

export const STATUS_LABELS: Record<ItemStatus, string> = {
  new: "New",
  preloved: "Pre-loved",
};

export const CONDITIONS: {
  value: Condition;
  label: string;
  summary: string;
  details: string;
}[] = [
  {
    value: "new",
    label: "New",
    summary: "Unworn, with no signs of use.",
    details:
      "Never worn. Used for brand-new stock such as our kids' range.",
  },
  {
    value: "premium-plus",
    label: "Premium+",
    summary: "Our highest pre-loved grade: as close to new as a worn pair gets.",
    details:
      "No visible signs of wear. Uppers are spotless, there is no creasing and the outsole looks unworn.",
  },
  {
    value: "premium",
    label: "Premium",
    summary: "Barely worn, with only the faintest signs of use.",
    details:
      "Clean uppers, at most very faint creasing, and an outsole with nearly all of its tread.",
  },
  {
    value: "excellent",
    label: "Excellent",
    summary: "Worn lightly, with minimal signs of wear.",
    details:
      "Uppers are clean, creasing is barely visible and the outsole has plenty of tread left.",
  },
  {
    value: "very-good",
    label: "Very Good",
    summary: "Light wear such as minor creasing or small marks.",
    details:
      "Some creasing, small scuffs or light sole wear that doesn't affect comfort or fit.",
  },
  {
    value: "good",
    label: "Good",
    summary: "Visible wear but fully wearable.",
    details:
      "Noticeable creasing, marks or sole wear. Check the photos, which show the actual pair.",
  },
];

export const CONDITION_LABELS = Object.fromEntries(
  CONDITIONS.map((c) => [c.value, c.label]),
) as Record<Condition, string>;

/** 0 is the best grade ("new"), then Premium+, Premium, Excellent, Very Good, Good. */
export const CONDITION_RANK = Object.fromEntries(
  CONDITIONS.map((c, i) => [c.value, i]),
) as Record<Condition, number>;
