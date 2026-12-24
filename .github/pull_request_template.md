## What and why

<!-- What does this change, and why is it needed? Link the issue it closes: "Closes #123". -->

## How it was tested

<!-- Commands you ran and what you checked by hand. Screenshots help for UI changes. -->

- [ ] `bun run verify` passes
- [ ] Tests cover the change (every bug fix has a test that fails without it)

## Agents

<!-- Which coding agent helped with this change, if any? This is for disclosure only. -->

## Deploy notes

<!-- Delete what does not apply. -->

- [ ] Adds a D1 migration (`bun run deploy` applies it before the new code goes live)
- [ ] Adds a Durable Object migration (the `migrations` list in `wrangler.jsonc`)
- [ ] Adds an environment variable or secret (in `.dev.vars.example` and `docs/self-hosting.md`)
