# Re-review: needs-you notifications while the app is hidden

Branch `operator/notify-when-hidden` @ `c59dd0c`, fix commit `452bba2` only. Main @ `75ad044` is already merged in.
No app was launched. "Read" below means judged from the source.

## Verdict: HOLD, for J1 only

H1 and H2 from #5182 are fixed. The extra rule, `askedHere`, has a gap that makes a waiting lane silent. One added
condition closes it. If that condition and its test are the only change, I do not need to see it again.

## Finding

### J1. A resumed lane that needs input can stay silent (medium, reproduced, new in this commit)

`electron/src/main/transcript.ts`, `Transcript.askedHere`

A lane reads as `asking` for two reasons: an open `AskUserQuestion` in its transcript, or Claude Code's session
file saying `input needed`. The second also happens when an MCP server asks the user for input, which
leaves no question in the transcript (`dev/results/typing-hold-probes-2026-12-07.md`).

`askedHere` looks at the time of the last question ever read, also when that question was answered. In a resumed
lane that is an old one, so the answer is "not asked here", and `fresh` drops the new request. It is then marked as
decided and never announced, and the badge does not count it.

Reproduced with the real `Transcript`, watch and notifier, with the window not looked at. Each lane was resumed, ran
a new turn, and then needed input:

| Transcript before the resume | What then happens | Notices | Badge |
|---|---|---|---|
| Has an old, answered question | `input needed`, no question recorded | **0** | **0** |
| Has an old, answered question | `input needed`, question recorded one read later | **0** | **0** |
| Has no question | `input needed`, no question recorded | 1 | 1 |
| Has no question | `input needed`, question recorded one read later | 1 | 1 |

**Scenario:** a lane that once asked a question is suspended and resumed. An MCP server then asks for input while the
user is in another app. The lane waits and nothing says so. The second row needs the session file to be seen before
the question's record; I did not measure how often that happens.

**Fix:** judge only a question that is still open: `askedHere` returns undefined when `openQuestions` is empty, and
the phase decides, as before. I tried this in a scratch copy: all four rows give 1 notice and a badge of 1, and
Code's 12 tests in `needs-you-resumed.test.ts` still pass. Add the first two rows as tests.

## Answers to your questions

**(1) H1 is closed.** `index.ts` uses `reportedSessions()`, which leaves out a lane until the tailer has reported it.
The new test file uses the real `Transcript`, watch, notifier and lane rules with files on disk, and covers my four
cases. Its long files are over the 64 MB read limit, and it checks that they take more than one read.

**(2) The `askedHere` rule**

- **Clock and format:** both times come from this Mac's clock. A time written with `+00:00` instead of `Z` is read
  correctly. If the clock is set back while a lane runs, its new questions look old until the clock catches up or
  the lane restarts (read). That is rare.
- **No timestamp, or one that cannot be read:** the result is undefined and the phase decides. Confirmed.
- **Asked in the same second as the start:** the comparison is in milliseconds and includes equality. The start is
  recorded just after the process is launched, and Claude Code has to load before it can ask.
- **Lane restarted with a question still open and never announced:** it is not announced and the badge does not count
  it. Confirmed. The user does miss it, but this is not new: the rules never announced a lane first seen as
  asking, and a restart always gave it a new id. The lane still shows as asking in the rail and in the menu's
  "Needs you" section.
- **Conversation continued in another file:** the old question there is not announced. Code's test covers it with the
  real tailer, and it is an improvement.
- **Other callers of `notifyStep`:** none in the renderer. The only caller is `needs-you-watch.ts`. Cmd-J uses
  `needsYouLanes`, which does not set or need `askedHere`.

**(3) H2 is closed.** The switch stores the value and then calls the listener, which sends the context at once. Sending
does not change the setting, so there is no loop. The view sends its first context before it subscribes, and an
unchanged context is not sent again. The subscription is removed with the timer.

**(4) No write to a lane was added.**

## Left open by Code, and I agree

- H3 to H5 from #5182.
- A live lane whose conversation moves to another file while a question is open may be announced twice. This was so
  before.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `needs-you-resumed` (electron) | 12 passed |
| `needs-you`, `stranded-needs-you` (root) | 66 passed |

I did not run `build:main` or the full suites. Code reports both suites passing.

## Recommendation

Code should add the condition and the two tests. Then it can be merged.
