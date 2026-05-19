# DropShelf Microcopy Style Guide

Match Polaris's voice: **direct, friendly, terse.** When in doubt, write less.

## Principles

1. **Lead with what happened or what to do.** Don't preamble.
2. **Imperative CTAs.** "Run your first Drop" — not "You can start a Drop here."
3. **Blame-neutral errors.** State what failed and what the merchant can do. No apologies, no jargon.
4. **Numerals over words.** `5 photos`, not `five photos`.
5. **No "please."** Tone carries politeness.
6. **No emojis in error or critical UI** (acceptable in marketing copy or celebratory empty states).
7. **Sentence case.** Headlines and buttons: `Run your first Drop`, not `Run Your First Drop`.

## Do / Don't pairs

| ✓ Do | ✗ Don't |
|---|---|
| `Run your first Drop` | `Click here to start a Drop` |
| `Couldn't process 3 photos` | `Oh no! Something went wrong with 3 photos` |
| `Processing 142 of 200 photos` | `Your photos are currently being processed` |
| `8 photos need your review` | `You have some items that require attention` |
| `Trial ends Friday` | `Just so you know, your trial is wrapping up on Friday` |
| `Upload failed. Retry.` | `Pipeline error: code 5xx during upload stage` |
| `No drops yet` | `Looks like you don't have any drops yet!` |
| `Activate plan now` | `Click here to activate your plan early` |

## Error message template

> [What happened, past tense] [What to do, imperative]

Examples:
- "Couldn't upload 3 photos. Check your connection and retry."
- "Plan upgrade failed. Try again or contact support."
- "We lost connection to the pipeline. Reconnecting…"

## Empty-state copy pattern

> [Value statement, one line] [Imperative CTA] [Optional: help link]

Examples:
- "Turn your photo dump into a finished catalog in minutes. **Run your first Drop**. How DropShelf works →"
- "All photos matched with high confidence. Nothing to review."

## Status badges

Use Polaris tone words exactly:
- `Completed` — neutral
- `Processing` — info
- `Needs review` — attention
- `Failed` — critical
- `Draft` — subdued

## Cents-and-credits language

- `credit` (lowercase, singular/plural). "10 credits used today."
- `$X.XX` for money, no "USD" or symbol prefix.
- "You have 510 credits" — not "Your credit balance is 510."

## Date/time formatting

- Short relative for recent: `2 hours ago`, `Yesterday`, `May 12`.
- Absolute for past month+: `May 12`, `Apr 28`.
- Drop completion: `Completed in 4 min 12 sec`.

## CTAs by surface

| Surface | CTA |
|---|---|
| Drops list (empty) | `Run your first Drop` |
| Drops list (header) | `New Drop` |
| Upload step (after photos in) | `Process N photos →` |
| Review Queue (per card) | `Accept ✓` / `Reject` |
| Review Queue (footer) | `Finish Drop →` |
| Trial in progress | `Activate plan now` |
| Cap exceeded | `Raise your usage cap` |
| Settings exit | `Save and exit` (not `Save changes`, not `Done`) |

## Forbidden phrases

- "Please" anywhere in product UI
- "Sorry" or "We apologize" in errors
- "Oops!" or any cute error language
- "Awesome!" "Yay!" or celebratory adjectives in success messages
- "Something went wrong" with no further info
- "Click here" — always use a meaningful link label
