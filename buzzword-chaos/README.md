# BuzzWord Chaos

A voice-room party word game designed for the Free4Talk external-app iframe.

## Run locally

Open `index.html` in a browser for the built-in local preview. The preview creates a demo host and two demo guests so you can inspect the interface. For Free4Talk development, serve the folder from the configured local development origin and use the matching Free4Talk parent origin in `js/free4talk.js`.

## Game modes

- **Party:** the current speaker explains the secret word; every other player can type guesses. The guesser receives the main score and the speaker receives an assist bonus.
- **Team Battle:** the speaker's teammates guess. The opposing team can see the secret words and use the buzzer. Correct answers score for the speaker's team.
- **Cipher 20:** explain the 20-word board in any order. When all 20 are solved, a fresh board is dealt while the turn timer continues.
- **Classic Card:** one word is active at a time.

Every player gets one speaking turn per round. The host advances to the next speaker after each turn summary. The first speaker is randomized at the beginning of a match.

## Recent improvements

- Added role checks for guesses, solve actions and buzzer actions on the host-authoritative game state.
- Added a short buzzer cooldown to prevent repeated clicks from instantly draining the timer.
- Restricted team guesses to the speaker's team and buzzer actions to the opposing team.
- Improved typo matching to reduce false positives on long words.
- Made the winner celebration stable across clients instead of selecting a new award on every render.
- Added winner/tie summaries and score sorting on the final podium.
- Handled players leaving or joining while a match is running; a disconnected speaker's turn ends cleanly.
- Randomized the opening speaker and require at least two players to start.
- Clarified the rules and scoring in the in-game help.

## Files

- `index.html` — screens and interface markup
- `css/style.css` — responsive visual styling
- `js/free4talk.js` — Free4Talk postMessage bridge and local preview
- `js/game.js` — host-authoritative game logic and rendering
- `js/words.js` — original word packs and custom pack parser
- `js/audio.js` — synthesized sound effects
- `js/awards.js` — awards and confetti
- `icon.png` — app icon

## Important integration note

The Free4Talk bridge is retained from the supplied project. The browser-only local preview is useful for checking the interface, but it does **not** simulate real multi-browser Free4Talk networking. Before publishing, test the app inside a real Free4Talk room with multiple accounts, including guest joins/leaves, team mode, minimized display mode, and host disconnect/reconnect behavior.
