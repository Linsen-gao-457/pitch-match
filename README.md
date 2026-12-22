# Pitch Match

https://linsen-gao-457.github.io/pitch-match/

Single-note pitch matching for singers, as an installable web app.

1. Find your comfortable range by singing.
2. Practise matching notes with a live tuner.
3. Test: match 10 random notes with the tuner hidden. 8 within ±25 cents, in the right octave, passes.

Audio is processed on the device and never recorded or sent.

Run locally: `python3 -m http.server`, then open http://localhost:8000. Tests: `node --test`.

When you change an app file, bump `CACHE` in `sw.js` so installed copies update.
