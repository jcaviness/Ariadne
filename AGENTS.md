# Working on Ariadne

Ariadne runs on a timer with no AI in it. An AI helps in two places only: designing a part, and fixing the code. Do not add an AI call to the pipeline.

## Send a part to print

`PRINTING.md` is the whole guide: what is loaded, how to choose the filament, how to send a job and what the answers mean. Ariadne puts a copy in the print folder as `AGENTS.md`, beside a `STATUS.txt` that it keeps up to date.

The print folder is Google Drive or a folder on the server. `ARIADNE_STORAGE` in the server's settings says which one is in use, and only that one is read.

## Fix something

- Start with `node bin/ariadne.js doctor` and `node bin/ariadne.js status` on the server. Neither one heats or moves the printer.
- `src/pipeline.js` holds every decision, `src/gate.js` the printer check, `src/vision.js` the plate check, `src/watch.js` the check for failed prints, `src/job.js` the job file rules, `src/status.js` the page that `STATUS.txt` shows.
- Run `npm test`. Add a test to `tests/pipeline.test.js` with each change to a decision.
- `README.md` covers setup and teaching the plate.

## Never

- Never start a print, a swap or live mode as a test.
- Never loosen the plate check to get a print going. When it calls an empty plate occupied, take more empty pictures in that light, add some as references, and run `plate prove` again.
- Never raise the levels in `src/watch.js` to stop a warning. When it warns about good prints, save the picture and look at what it saw.
- Never take the printer's word that a print worked: it also says "finished" when the part came loose. The camera has the last word (`ended` in `src/pipeline.js`), and nothing may skip it or the look for loose strands before a swap.
- Never run two copies against one printer.
- Never put an address, serial number, user name, password or code in this repo. It is public.
