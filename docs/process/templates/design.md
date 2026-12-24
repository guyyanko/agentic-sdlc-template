<!-- How to use: the UX designer writes this to .build/requests/<id>/design.md. It describes; it does not ship code. Developers build from the file and the product walker checks against it. -->
## Design

## Summary
<At most 10 lines: the flow in one sentence, how many screens change, anything new in the design system, anything the person must choose.>

## Flow
1. <where the person starts> → <what they do> → <what they see>

## Direction
<Unslop's direction in five lines, within `docs/design/`: the feel, the type, the color use, the density, the one thing that makes it ours. The person's approval of this design is its approval. "None" for a change that keeps today's look.>

## Screens
For each screen that is new or changes:

### <Screen name> (`<route>`)
- **Who sees it:** <a kind of user in the glossary | someone not signed in>
- **Purpose:** <one sentence>
- **Layout:** <top to bottom: the parts, in words; phone first, then wide>
- **States:** empty · loading · filled · error · no permission. Say what each shows.
- **Copy** (exact words): heading "<…>"; primary button "<…>"; empty state "<…>"; errors "<…>".
- **Components:** <design-system components used; new ones named and described>

## Rules for this design
- Plain language. No internal names, ids or raw error codes on screen.
- Light and dark: text contrast at least 4.5 to 1; say which tokens are used.
- Works at phone width (360 px) without sideways scrolling.
- Keyboard and screen-reader basics: labels on inputs, focus visible, buttons are buttons.

## Questions for the person
- <choice with a recommendation> (None.)
