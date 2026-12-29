# Changelog

## Improved build

- Host now validates who is allowed to guess, mark a word solved, or press the buzzer.
- Team Battle now enforces the intended roles: speaker's team guesses; opposing team can buzz.
- Buzzer clicks have an 1.8-second host-side cooldown.
- Guess matching is less permissive for long answers to reduce accidental false matches.
- Word scores now use difficulty plus modest length/phrase bonuses; sudden death doubles the result.
- First speaker is randomized, and a match cannot start with fewer than two room participants.
- Participant join/leave changes are reflected in the turn queue; a speaker leaving ends that turn cleanly.
- Victory award is chosen once by the host and synchronized, rather than changing on repeated renders.
- Final podium is score-sorted and the victory screen reports the winning score/team or a tie.
- Rules/help text now explains Party, Team Battle, turns, buzzer and scoring.
- Removed leftover skip-button logic and styling.
