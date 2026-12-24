# Design system

## Summary
- The look and the voice of the product, in one place, so every screen feels like the same product.
- [`direction.md`](direction.md): the approved look and the shared parts.
- [`tokens.md`](tokens.md): colors, type and sizes.
- [`voice.md`](voice.md): language and wording rules.
- These are skeletons until the first screen request fills them. Designs of single requests stay in the request folders; this folder holds only what every screen shares.

## Rules that already hold

- **Tokens, not values.** Colors, spacing, radius and type sizes come from CSS variables. A screen never hard-codes a color.
- **Light and dark from the start.** Every token has both. Body text has a contrast of at least 4.5 to 1 on its background, and edges of controls and meaningful shapes at least 3 to 1.
- **Screen sizes.** Screens work at 360 px wide without sideways scrolling.
- **Touch targets** at least 44 px. Nothing depends on a drag, a long press or a hover.
- **State is always a shape and a word,** never color alone.
- **Plain words.** Copy is for someone who may not be technical. No jargon, ids or raw error codes. Money, where there is any, shows its currency. More in [`voice.md`](voice.md).
- **Every state is designed:** empty, loading, filled, error, no permission.
- **Basics of access:** inputs have labels, focus is visible, buttons are buttons, images have text, and actions work from a keyboard.
- **Motion.** Respect reduced motion. Nothing flashes.
- **Test pictures** use made-up people only.
