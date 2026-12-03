# Cloud Claude

## Skill routing

When the user's request matches an available skill, ALWAYS invoke it using the Skill
tool as your FIRST action. Do NOT answer directly, do NOT use other tools first.
The skill has specialized workflows that produce better results than ad-hoc answers.

Key routing rules:
- Product ideas, "is this worth building", brainstorming → invoke office-hours
- Bugs, errors, "why is this broken", 500 errors → invoke investigate
- Ship, deploy, push, create PR → invoke ship
- QA, test the site, find bugs → invoke qa
- Code review, check my diff → invoke review
- Update docs after shipping → invoke document-release
- Weekly retro → invoke retro
- Design system, brand → invoke design-consultation
- Visual audit, design polish → invoke design-review
- Architecture review → invoke plan-eng-review
- Save progress, checkpoint, resume → invoke checkpoint
- Code quality, health check → invoke health

## Design System
Always read `DESIGN.md` before any visual or UI decision. The **"Personal Assistant App
Language: Companion"** section (near the end) is the source of truth for this app — home is
the conversation, a character with a name chip sits top-center, the chrome is nearly
colorless with one action blue, Wanted Sans (self-hosted) at medium-bold weights, drawn line
icons and **no emoji anywhere**, Korean up/down stock colors, and the `~` estimate and
provenance rules. The approved mockup is `docs/superpowers/specs/2026-12-03-companion-mockup.html`.
The earlier sections are Apple *marketing* language and must NOT be applied literally to the
app. Do not deviate without explicit user approval; in QA, flag code that doesn't match.
