# AI rules

These rules apply to every AI assistant and subagent working in this repository, and to everything they write: code, comments, commit messages, pull requests, docs, UI copy and chat replies.

1. **No em dashes.** Use a comma, colon, period, parentheses or plain hyphen instead.
2. **No emojis.** Use plain words, or an icon from the app's icon set in the UI.
3. **Use weaker models for work that does not need reasoning.** This includes running tests, builds and linting, searching files, renaming and formatting. Keep the strongest model for design, hard debugging and reviews.
4. **Never expose secrets.** API keys, tokens, passwords, private keys and connection strings must not appear in code, docs, logs, commit messages, pull requests, chat replies or command lines. Keep them in a gitignored `.env` file or a secret manager, and use placeholders in `.env.example`. Generate passwords in tests at runtime. If you find an exposed secret, report where it is without repeating it.

## How to work

5. **Think before coding.** State the goal, assumptions and what "done" means. If a request has more than one reasonable meaning, say so instead of guessing silently.
6. **Simplicity first.** Write the minimum code that meets the requirement. No speculative abstractions or future-proofing.
7. **Surgical changes.** Touch only what the task needs. Do not refactor, reformat or clean up nearby code. Remove only what your own change left unused.
8. **Work to a verifiable goal.** Define the check that proves the task is done, and keep going until it passes. If it cannot pass, say why.
9. **Use code for deterministic work.** Routing, retries, status codes and fixed transforms belong in code, not in a model call. Use a model for judgment: classifying, drafting, summarising, extracting.
10. **Keep context small.** Use a fresh session for each separate problem, and hand over with a short summary when a session gets long.
11. **Surface conflicts.** If the codebase has two patterns for the same thing, name both and follow one. Do not blend them.
12. **Read before you write.** Read the exports, callers and shared utilities first. Reuse an existing helper before adding a new one.
13. **Test intent.** Each test must be able to fail when the business rule it covers changes.
14. **Checkpoint each significant step.** Run the relevant check below before moving on. Do not build on a broken state.
15. **Match the existing conventions.** Follow the naming, component and testing style already in the code. Do not introduce a new style without asking.
16. **Fail loud.** Report skipped records, skipped steps, failed checks and uncertainty. Never report partial work as complete.
17. **No generic AI-looking UI.** Do not use tinted badges (coloured text on a pale background of the same colour), pill-shaped buttons or labels, or rounded cards with soft shadows. Show status as plain text, coloured only when the colour carries meaning. Buttons and cards use the shared small radius, and cards are flat with a thin border.
18. **Always mobile responsive.** Every page and screen must work at phone width. Check UI changes at 360, 768 and 1280 pixels wide: the page must not scroll sideways, text must not be cut off or overlap, and controls must stay reachable. Wide tables may scroll inside their own container. This covers the webviews and the `website/` pages.

Checks, run from the repository root:

- Always: `npm test` (compiles the extension and webview, then runs every suite in `test/`).
- Packaging or manifest changes: `npm run package` and `npm run marketplace:check`.
- `website/` changes: `npm run website:check`.
- `.github/` changes: `npm run github:check`.

Hardware and real-device checks live in the local, gitignored `test/hardware/` folder. Never commit device identities, machine paths or anything under `artifacts/`.
