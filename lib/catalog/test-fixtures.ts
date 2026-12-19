import type { Condition, Department, Product } from "./types";

/* Stand-in products for unit tests: only what each test sets differs. */

let n = 0;
export function makeProduct(extra: Partial<Product> & { size?: number; stock?: number } = {}): Product {
  n++;
  const { size = 42, stock = 1, ...rest } = extra;
  const department: Department = rest.department ?? "men";
  const condition: Condition = rest.condition ?? (department === "kids" ? "new" : "very-good");
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    itemCode: `ITEM-${n}`,
    slug: `shoe-${n}`,
    name: `Shoe ${n}`,
    brand: "Nike",
    department,
    styles: ["sneakers"],
    status: department === "kids" ? "new" : "preloved",
    condition,
    conditionNotes: [],
    colour: "White",
    price: 5000,
    regularPrice: null,
    description: "",
    lightUp: null,
    images: [{ src: "/x.jpg", alt: "x", width: 1, height: 1, showsDefect: false }],
    variants: [{ sku: `S-${n}`, size, stock }],
    listedAt: `2026-12-${String((n % 28) + 1).padStart(2, "0")}T00:00:${String(n % 60).padStart(2, "0")}Z`,
    ...rest,
  };
}
