# Repository instructions

Buridan is a mobile app (iOS and Android) for couples who both answer "I don't
know, what do you want?" It keeps a shared list of ideas and offers fair, quick
ways to pick from it. The name comes from Buridan's donkey, which starved
between two equally good haystacks.

- Route feature and bugfix work through the owner's `development-loop` skill
  (doyled-it-skills), which runs the upstream Superpowers stages. Run
  `stress-test` before asking for design approval.
- Ask the owner questions through the client's question dialog
  (`AskUserQuestion` in Claude Code) so they pop up in the app, never only in
  chat text. Make each question make sense without the chat around it.
- Research lives in `docs/research/`, dated. Recheck volatile facts (prices,
  free-tier limits, OS and SDK versions, vendor status) before relying on them.
  Design specs go in `docs/superpowers/specs/`.
- Use Conventional Commits and the owner's personal git identity, not a work or
  noreply address. Do not add coauthors. Work on feature branches.
- Standing authorization from the owner (2026-12-09): any work session may
  push `feat/`, `fix/`, `docs/` and `chore/` branches to doyled-it/buridan
  and open draft pull requests there. `.claude/settings.json` encodes it.
  Every other remote write needs the owner's explicit authorization,
  including pushing to main, merging, force pushes and deleting branches.
- Keep prose free of em dashes and emoji. Do not commit secrets, private
  configuration or transcripts.
- Keep AGENTS.md canonical; CLAUDE.md imports it. Update these instructions
  with new repo conventions.
