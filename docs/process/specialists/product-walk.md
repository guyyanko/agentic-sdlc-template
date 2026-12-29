# Specialist: product walk

**When to use:** the request changes something a person sees (a screen, copy, a flow, an email). Run it after Verify. `devflow prompt walk <id>` makes the prompt of the `product-walker` who does it, and that prompt names this page.

## Add-on prompt

Walk every changed screen like the people who will use it. They may not be technical. Walk as each kind of user in `docs/product/glossary.md` that the change is for.

1. **Start the end-to-end stack.** Use `pnpm e2e --up` (it builds the stack from the branch and leaves it running on its own ports; `pnpm e2e --down` removes it) (see `docs/process/safety.md`). Never open the person's own local stack or anything real. If the project has not set up `pnpm e2e` yet, say so and return `blocked`.
2. **Compare with the spec and the design.** For each changed screen, read the matching part of `spec.md` and `design.md` in the request folder and check every state: empty, loading, filled, error, no permission.
3. **Plain language.** Copy is for the people who use the product, not for an engineer. No jargon, no internal names, no ids, no raw error codes. Money, where there is any, shows its currency. Dates show a clear format.
4. **Contrast.** Measure the contrast ratio of the new or changed text and controls in **light and dark** themes, and write the numbers down (body text at least 4.5 to 1).
5. **Phone width.** Check 360 px wide: nothing cut off, no sideways scrolling, buttons reachable with a thumb.
6. **CSS classes.** Check that every class the change uses exists. A class that is not defined silently renders nothing.
7. **Screenshots.** Save a screenshot of every changed screen, light and dark, into `.build/requests/<id>/walk/` (local). No real people's data in a screenshot.

Write `walk.md` in the request folder (Summary first, its first line `Product walk: pass` or `fail`): a row per screen with the spec section, the states checked, the contrast numbers, and pass or fail. Anything a user would find confusing is a finding, even if it works. Stop the stack and remove what you started before you reply.
