# Working on Ariadne

Ariadne runs on a timer with no AI in it. An AI helps in two places only: designing a part, and fixing the code. Do not add an AI call to the pipeline.

## Send a part to print

1. Write the design, as `.scad` or `.stl`. Units are millimetres, the part sits flat on the bed, and it fits 180 x 180 x 180.
2. Put the design in the print folder's `Inbox` first.
3. Then put the job file beside it, as `<job_id>.json`. Use a new `job_id` for every print, also when you repeat one.

```json
{
  "job_id": "PRT-010",
  "part_name": "Cable clip",
  "source_file": "PRT-010_cable_clip.scad",
  "mode": "lan_dev_direct",
  "filament": { "type": "PLA" },
  "ams_lite": { "target_slot": 1 },
  "layer_height_mm": 0.2,
  "infill_pct": 15
}
```

`source_file` is the exact name of the design. `mode` is `lan_dev_direct` to print, or `dry_run_fallback` to slice only. `target_slot` is 1 to 4 and must hold that filament. The last two lines are optional.

The print folder is Google Drive or a folder on the server. `ARIADNE_STORAGE` in the server's settings says which one is in use, and only that one is read.

That is all. Do not wait for the print or keep checking on it. Within a few minutes `Sliced/<job_id>.slice_report.json` says whether the part was accepted and why not. Everything after that goes to Home Assistant and the owner's phone.

## Fix something

- Start with `node bin/ariadne.js doctor` and `node bin/ariadne.js status` on the server. Neither one heats or moves the printer.
- `src/pipeline.js` holds every decision, `src/gate.js` the printer check, `src/vision.js` the plate check, `src/job.js` the job file rules.
- Run `npm test`. Add a test to `tests/pipeline.test.js` with each change to a decision.
- `README.md` covers setup and teaching the plate.

## Never

- Never start a print, a swap or live mode as a test.
- Never loosen the plate check to get a print going. When it calls an empty plate occupied, take more empty pictures in that light, add some as references, and run `plate prove` again.
- Never run two copies against one printer.
- Never put an address, serial number, user name, password or code in this repo. It is public.
