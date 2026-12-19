# Storefront measurement plan

The shop has no analytics today, so none was added. If the owner picks a
tool, measure the storefront changes with these events and comparisons.
Treat any improvement as a hypothesis until it is measured.

## Events

| Event | When | Properties (no personal data) |
| --- | --- | --- |
| `search_zero_results` | A shop search returns nothing | department filter, whether a size was read from the search. Never the search text. |
| `size_selected` | A size filter or homepage size shortcut is used | section (men, women, kids), EU size |
| `promotion_click` | A sale or budget shortcut is opened | shortcut id |
| `product_view` | A product page is shown | department, pre-loved or new, grade, in stock |
| `add_to_cart` | Added to the cart | department, pre-loved or new |
| `delivery_checked` | The cart's delivery check answers | outcome (quoted, free, not served, at checkout). Never the city. |
| `checkout_start` | The checkout page opens with items | item count |
| `order_placed` | An order is placed | department mix, item count |

Send each event once per action (deduplicate on page reloads and retries).
Never send search text, names, phone numbers, addresses, cities or private
order links. Respect consent rules if the chosen tool needs them.

## Comparisons (by device and department)

- Zero-result search rate, before and after sizes were read from searches.
- Size selection → product view.
- Product view → add to cart.
- Add to cart → checkout start → order placed.

## Data gaps to close first

- No UK/US conversion or foot length for half sizes, adult sizes above 46, or
  kids' sizes above 30 (the size guide shows a dash; nothing is interpolated).
- No insole measurements.
- 162 pre-loved pairs had no wear notes, and 18 descriptions named a different
  grade from the pair's own, on 2026-12-18. Run `npm run check:copy` (read-only)
  to list them.
