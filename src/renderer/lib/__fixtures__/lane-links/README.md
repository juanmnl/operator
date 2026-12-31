# Captured Claude Code output for lane-links

`claude-code-2.1.358-100-columns.json` and `claude-code-2.1.358-89-columns.json` are two sessions
of the installed Claude Code 2.1.358, captured by Review on 2026-12-30 (Review #6460). Claude
Code ran in a pty with a config folder of its own and a local stand-in for the API that returned
prepared replies. Each session has 20 turns.

- `columns`: the terminal's width.
- `printed`: the addresses of each prepared reply, which is what the list must hold.
- `chunks`: `[milliseconds since start, text]` for each read from the pty, in order.

The replies are bulleted and numbered lists, lists with labels, tables, and addresses too long
for one row. `lane-links-captures.test.ts` feeds the chunks to the scanner and requires every
printed address in the list and nothing else.

What is in them besides the replies: Claude Code's start screen (its version, the model name
with "API Usage Billing", a temporary scratch folder path), its tips and spinner words, and the
prompts `PROBE 0` to `PROBE 19`. Checked before they were copied here: no user name, no home
folder path, no key or token, no account name. The API key the session used was a dummy and is
not in the output.

The scripts that made the captures are in
`dev/results/terminal-links-list-review-2-2026-12-30/` (`gen.cjs`, `mock.cjs`, `run.py`).

## Text typed into a working lane

`../lane-links-typed/` holds three more sessions of Claude Code 2.1.358 at 100 columns, captured
by Review on 2026-12-30 (Review #6469 M1) with the same stand-in for the API. In each, a message
with three addresses was put into the prompt box while a reply was streaming: typed at 100 ms a
key; typed at 2, 5 and 30 ms a key (three messages); and pasted plainly, pasted with brackets,
and sent as Operator's submit queue sends it (three messages).

- `columns`: the terminal's width.
- `typed`: the addresses of each message.
- `chunks`: `[milliseconds since start, text]` for each read from the pty, in order.

They are in a folder of their own because the list may hold a few known pieces for them, which
the test names one by one, while the reply captures above must hold none.

Checked before they were copied here, as above: no user name, no home folder path, no key or
token, no account name. The capture's scratch folder path, which appears once in each start
screen, is replaced by `/tmp/xxx…` of the same length, so that no column moves. The model name
with "API Usage Billing" is still in the start screen, as in the two captures above.

The original captures and the script that counts the pieces are in
`dev/results/terminal-links-list-review-3-2026-12-30/` (`*.bin`, `*.json`, `*.truth`, `score.cjs`).
