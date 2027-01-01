# Working on Ariadne

Ariadne runs on a timer with no AI in it. An AI helps in two places only: designing a part, and fixing the code. Do not add an AI call to the pipeline.

## Send a part to print

`PRINTING.md` is the whole guide: what is loaded, how to choose the filament, how to send a job and what the answers mean. Ariadne puts a copy in the print folder as `AGENTS.md`, beside a `STATUS.txt` that it keeps up to date.

The print folder is Google Drive or a folder on the server. `ARIADNE_STORAGE` in the server's settings says which one is in use, and only that one is read.

## Fix something

- Start with `node bin/ariadne.js doctor` and `node bin/ariadne.js status` on the server. Neither one heats or moves the printer.
- `src/pipeline.js` holds every decision, `src/gate.js` the printer check, `src/vision.js` the plate check, `src/watch.js` the check for failed prints, `keepUp` in `src/pipeline.js` how passes follow each other during a print, `src/seen.js` the proof that it works with this camera, `src/moves.js` and `addSwap` in `src/gcode3mf.js` the plate swap, `src/job.js` the job file rules, `src/filament.js` which slot a print takes, `src/sets.js` plates that belong together, `src/status.js` the page that `STATUS.txt` shows.
- Run `npm test`. Add a test to `tests/pipeline.test.js`, or `tests/sets.test.js` for sets and filament, with each change to a decision. `tests/rig.js` is the pretend printer they share.
- `README.md` covers setup, teaching the plate and how a swap works. `ROADMAP.md` says what comes next, with an issue for each piece.

## Never

- Never start a print, a swap or live mode as a test.
- Never loosen the plate check to get a print going. When it calls an empty plate occupied, take more empty pictures in that light, add some as references, and run `plate prove` again.
- Never raise the levels in `src/watch.js` to stop a warning. When it warns about good prints, save the picture and look at what it saw.
- Never take the printer's word that a print worked: it also says "finished" when the part came loose. The camera has the last word (`ended` in `src/pipeline.js`), and nothing may skip that look or call a print good without it.
- Never home the printer with a part on the plate. `FIND` in `src/moves.js` is the one way to find a lost position, and only after the camera has shown its corner empty — or, when the camera is unsure after retries, when the sliced footprint of the part on the plate plus a 15 mm safety margin clearly misses the touch-down corner (`X25 Y175`). If the camera confidently sees something in the corner, or the footprint is unknown or overlaps the corner, stop and hold.
- Never call the check for failed prints working because it stays quiet on good prints. It works once `watch prove` passes on real strands.
- Never make a swap wait for the bed to cool. The owner wants plates to go while they are warm, so that the part stays on its plate.
- Never start anything after a swap before the camera has shown that the old plate is off the front (`gone`) and the new one is clear (`arrived`), and never push an old plate twice.
- Never print a failed plate of a set more than once more by itself, and never go on after two failures in a row.
- Never run two copies against one printer.
- Never keep a second video stream of the plate camera open while Ariadne prints. The camera allows only a few connections, and Ariadne then misses looks. Take the pictures it saves instead.
- Never put an address, serial number, user name, password or code in this repo. It is public.
