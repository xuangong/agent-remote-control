# Shared memory ("about you") and skills: design

Status: proposal, 2026-11-29. No code. The owner decides the open questions (section 4) before building.

Both features reuse paths that exist: the standing-instructions message (`botInstructions`, `standingInstructionsText` in
`packages/agent-remote-protocol/src/bots.ts`, hashed and re-sent by `packages/agent-relay-core/src/inboxes.ts`), the `remember` and
`forget` tools (`packages/agent-controller/src/bot-tools.ts`, rules in `packages/agent-relay-core/src/bot-memory.ts`), and the
Controller's skill installation (`session-skills.ts`; Claude Code gets a local plugin through `hostAccess.skills`, Codex gets files in
`<codexHome>/skills` through `installCodexSkills`).

## 1. Shared memory: "about you"

### Today

A bot's memory is up to 50 facts of 300 characters (`BOT_MEMORY_FACTS`, `BOT_FACT_LIMIT`), part of that bot's standing instructions.
A preference the person states to one bot is unknown to the others. The person's time zone is an account setting used by routines.

### Comparison

- Grok Bot shares "a few facts, like your name and time zone" across all bots; per-bot memory stays separate.
- OpenMausBot keeps an "About me" file next to per-bot `MEMORY.md`; the bot's memory upkeep may promote a fact about the person to it,
  and the person can edit it. Its memory is plain files with a loading budget and a journal with undo.

### Design

**One account record, `about`**: a short list of facts, the same shape as a bot's memory (`BotFact`: id, text), so the existing add,
replace and forget rules (`remembered`, `forgotten`) are reused unchanged. Limits: 30 facts of 300 characters. Structured fields
(name, time zone, language) are not separate columns: the person writes them as facts ("My name is Xian", "Reply in Chinese"). The one
exception is the time zone, which stays the existing account setting; the instructions section prints it as a first line
("Time zone: Europe/Berlin") so routines and bots agree and there is no second source.

**Who writes.** The person, in Settings. Bots may add through a new tool `remember_about_person` (same arguments as `remember`, plus
`replace`), and `forget_about_person`. Recommendation: bots may write, because "remember I prefer short answers" said to any bot
should work everywhere, but every bot write shows in Settings as a quiet line "added by <bot>, <date>" with a one-click remove, and
the tool description limits it to facts the person stated about themselves or asked to have remembered everywhere; it never records
what a bot inferred or read in a file. A bot's write of this kind is refused for a temporary bot and for a sub-session (they have no
standing); a bot answering a guest (below) cannot write it at all.

**Delivery.** A new section in `botInstructions`, after the primary section and before the mission:
`About the person you work for (shared by all your bots; the person keeps it in Settings; you add to it with remember_about_person):`
followed by the facts. It is part of the text that `instructionsHash` digests, so a change re-sends the standing-instructions message
to every standing bot at its next idle moment, exactly like a mission or primary-role change. The Relay passes the record into
`standingInstructionsText` and `instructionsHash` as a new argument; `BOT_INSTRUCTIONS_VERSION` goes to 16 and the behaviour scenarios
of the bots design section 11 rerun (the new text changes every bot's prompt). Cost: a write by the person costs one message per
standing bot; a burst is coalesced because the message is only queued when the hash differs from the last one sent.

**Privacy.** The facts reach only the account's own bots. A shared or guest viewer of a conversation sees what the bot says, not the
record: Settings is owner-only, and the record is never put into a payload other people read (shared pages, Trace exports, `read_bot`
of another account). Bots of the same account see it through their instructions, which is the point. A bot told to quote its
instructions is not a leak to a guest in a shared conversation only if that conversation is the person's own, so the base instructions
get one rule: never repeat the "about the person" section to anyone but the person. Facts are not for secrets: Settings says so and
the tool refuses text that looks like a key or token (the same redaction check that is used elsewhere in the Relay, if one exists; else a
small pattern check).

**UI.** Settings gets an "About you" page: a list of facts (add, edit, delete), the time zone field above it, and the count of the
limit. "Remember about me" from a bot: the person says it in chat; the bot calls the tool; its reply shows a normal tool line, with an
Undo action next to it that removes that fact. No new chat surface.

**Tests.** Unit: add, replace, forget, limits and duplicates share the `bot-memory.ts` tests (parametrised over both records); the
instructions text with and without the section; the hash changes when the record changes and not otherwise. Contract: protocol
fixture for the record and for the tool arguments. Integration: a change in the record queues one standing-instructions message to
two bots in the in-memory store, once. Behaviour scenario: a fact stated to bot A is applied by bot B (checked with a scripted
provider for the plumbing, one local run for the behaviour).

### Complexity note

One record, one section, two tools, one Settings page. No synchronisation with per-bot memory: a bot's own `remember` stays separate.

## 2. Skills

### What native CLIs do (as far as this checkout and the owner's references show; to be verified per CLI before building)

| Provider | Loads skills from | How we reach it today |
|---|---|---|
| Claude Code | `~/.claude/skills/<name>/SKILL.md`, project `.claude/skills`, and plugins | The SDK option `plugins: [{ type: 'local', path }]` per session (`agent-provider-claude/src/session.ts`); nothing written into the person's home |
| Codex | `~/.codex/skills/<name>/SKILL.md` (and, in newer versions, project `.agents/skills`) | `installCodexSkills` writes into the Codex home; no per-thread skills, so the person's own sessions see them |
| OpenCode | Its skill directories (`.opencode/skills`, `~/.config/opencode/skills`, Claude-compatible `.claude/skills`); the Controller already lists them through `skill.list` | Not installed by us |
| pi | A skills directory under its home and a `--skill` option, per its docs | Not installed by us |
| Copilot CLI | `.github/skills` and `~/.copilot/skills`, per its docs | Not installed by us |
| DSH | Not applicable (no native skill concept) | Instructions |

Rows without code in this repository are recollections of each CLI's documentation, not checked here; a "native assumption check"
(`pnpm test:native:<cli>`) per CLI should confirm the directory and the frontmatter before that provider is switched on.

### Comparison

- Grok: skills are saved and shared across bots, and can be published to a team.
- OpenMausBot: `skill_manage` (create, update, import, enable, disable, delete; new skills are staged for the person's review) and
  `skills_list`; a deterministic "Skill Burger" workflow layer.

### Design

**One account-level library in the Relay**, one record per skill: `name` (kebab-case, 3 to 40 characters, unique per account),
`description` (at most 300 characters; it is what the native CLI shows the model to decide relevance), `body` (the SKILL.md text
without frontmatter, at most 32 KB), optional `files` (at most 8 files of at most 32 KB each, text only, relative paths without `..`),
`version` (an integer, incremented on each write), `author` (a bot id, or the person), `updatedAt`, `status` (`pending` or `active`).
The Relay renders SKILL.md as frontmatter (`name`, `description`) plus body; the library holds no frontmatter. Account limit: 50 skills
and 1 MB in total. Skills are not per bot: a bot never owns one. (A per-bot skill is what a bot's memory plus mission already are.)

**Tools for bots**, in the existing `agent_remote` namespace:

- `list_skills`: names, descriptions and versions, with a query; reading one by name returns its body and files.
- `save_skill`: create or update by name (`base_version` required for an update, so two bots do not overwrite each other; a mismatch
  returns the current version). One tool, not two: `update_skill` is `save_skill` with an existing name. Deleting is the person's
  action only.

**Who may create and approve.** A skill is an instruction that runs with the permissions of whatever bot loads it, so it is the one
place a bot could widen its own or another bot's reach. Recommendation: a skill saved by a bot is `pending` and does not reach any
CLI until the person approves it in the Skills page (view the rendered SKILL.md, Approve, Edit, Delete). The person's own saves are
`active` at once. An update by a bot to an `active` skill creates a pending revision; the active version keeps being distributed until
the person approves. With the owner's YOLO mode on (the person's standing approval for the chain, bots plan 9d) a bot's save is
`active` at once, because the person has already decided not to review that bot's actions; the Skills page still shows author and
version and the person can delete. Files are text only; the Controller never marks a materialised file executable, and a skill that
tells a bot to run a script relies on the bot's own tool permissions, as any instruction does. Names reserved for the Controller
(`agent-remote`) are refused.

**Distribution.** The Controller already receives account state for its bots. It adds the `active` skills as a versioned list (name,
version) and fetches a changed skill's content when it sees a new version, then materialises it:

- A namespaced directory `arc-<name>/` holding `SKILL.md` and its files, written atomically only when content differs (as
  `installCodexSkills` does), and removed when the skill is deleted or deactivated. Only directories with the prefix `arc-` that carry
  a marker line in their frontmatter (`metadata: arc-managed`) are ever removed, so the person's own skills are never touched; a
  collision with a person's own `arc-` directory without the marker is skipped and reported in Host diagnostics.
- Claude Code: the library is written into a Controller-owned plugin directory under the Controller state dir, next to the
  existing agent-remote plugin, and passed to sessions through the same `plugins` option. Nothing is written into `~/.claude`.
  Recommended over writing into the home.
- Codex: no per-thread option, so into `<codexHome>/skills/arc-<name>/`, as the agent-remote skill is today, with the same
  opt-out (`AGENT_HOST_CODEX_USER_SKILLS=0`). Consequence the person should know: their own Codex sessions see these skills too.
- OpenCode, pi, Copilot: Phase 2, only after the per-CLI check confirms the directory. If a provider cannot be confirmed, the
  fallback is below.
- Providers without native loading (DSH, or a CLI whose check fails): the standing instructions get one line listing the available
  skills (name and description, at most 30 lines), and `list_skills` with a name reads the body on demand. This fallback is also
  the cross-check that every bot can reach every skill regardless of provider.

Updates reach a running session at its next turn for Codex (skills list reloads) and at its next session start for Claude Code
(plugins are read at session creation); this is acceptable because a skill is saved for later use. The skills line in instructions
(fallback) is not part of the hashed standing instructions for natively loading providers, so a skill change never re-sends a
standing-instructions message to them.

**UI.** A "Skills" page in Settings: list (name, description, author, version, pending badge), a viewer and editor for SKILL.md
and files, Approve and Delete. "Save as skill" from a conversation: the person asks the bot ("save what you just did as a skill"); no
separate button in the first version.

**Safety summary.** Pending by default; size limits; text only; namespaced and marked materialisation; person-only delete;
no network import in the first version (OpenMausBot imports from GitHub; that is a separate trust decision and is deferred).

**Tests.** Unit: library rules (limits, versions, conflict on stale `base_version`, name rules, path rules); rendering of SKILL.md;
the Controller materialiser against a temporary directory (writes only on change, removes only marked `arc-` directories, leaves a
foreign `arc-` directory alone, atomic writes). Contract: protocol fixture of the skill record and the tool arguments, consumed by
Relay and Controller. Integration: Relay in-memory library to Controller materialiser to a scripted Codex home. Native check per CLI:
a materialised skill is listed by the CLI (`skills/list` for Codex, plugin load for Claude Code). Behaviour scenario: bot A saves a
method, the person approves, bot B (another provider) uses it.

## 3. Order and size

1. Shared memory (small: one record, one section, two tools, one page).
2. Skills library, tools, approval and Settings page; Claude Code and Codex distribution; instruction-line fallback for the rest.
3. Skills for OpenCode, pi and Copilot after their checks.

Open items go in `docs/superpowers/open-items/` and the component clauses in `docs/current/agent-remote/components/bot-workbench.md`
when the owner approves; this document changes neither.

## 4. Open questions

1. **May bots write the shared "about you"?** Recommend yes, with attribution and one-click removal in Settings.
   Alternative: person-only (safest, but "remember this" to a bot then does nothing for the others).
2. **Is the time zone one of the facts or a separate field?** Recommend keeping the existing account setting as the single source and
   printing it in the section.
3. **Do bot-saved skills need the person's approval?** Recommend yes by default (pending), automatic under owner YOLO.
4. **Skills for Codex land in the person's own Codex home.** Accept (as the agent-remote skill does today), or skip Codex in phase 1?
   Recommend accept, with the existing opt-out.
5. **Claude Code through a Controller-owned plugin (recommended) or into `~/.claude/skills/arc-*`?** The plugin never touches the
   person's home; the home would make the skills visible to the person's own sessions, matching Codex.
6. **Import of skills from GitHub or skills.sh, and publishing to a team?** Recommend deferring both: import is a trust decision,
   and we have no team accounts in the standalone workbench.
7. **Instruction-line fallback for providers without verified native loading**: accept as the first-release behaviour for OpenCode,
   pi and Copilot? Recommend yes; it needs no per-CLI work.
8. **Limits** (30 facts; 50 skills, 32 KB body, 8 files, 1 MB total): confirm or adjust.
