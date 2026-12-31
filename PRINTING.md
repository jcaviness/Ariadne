# Printing something with Ariadne

For the AI that is asked "print me X". Do all of it yourself. The owner does not want to choose filament, name slots or relay errors.

Ariadne is the program that prints. It has no AI in it: it checks a job, slices it, makes sure the plate is clear, prints, and swaps the plate afterwards. The part ends up in a basket. You design the part, choose the filament and read the answers.

This page and `STATUS.txt` lie in the print folder, beside `Inbox`, `Sliced` and `Done`. Ariadne writes both. Do not edit them.

## 1. Read STATUS.txt

It says what is loaded in each filament slot, how many spare plates are left, and how each job is doing. If it is more than two hours old, Ariadne is not running: tell the owner that, and send the job anyway.

## 2. Choose the filament

Choose from what is loaded and usable.

- **PETG** for anything that gets warm, stays outdoors or in a car, holds weight, or has to bend and snap.
- **PLA** for everything else: indoor parts, holders, toys, decoration.
- PLA for a part that would be better in PETG is fine when a failure would only be a nuisance. Say so in your answer.
- **Color:** the one asked for, else the nearest one loaded, else whatever suits the thing. A color is never a reason to ask, unless the owner named one and nothing like it is loaded.
- When two slots would do, take the one with more left on it. `about N% left` shows only for some spools. The print's weight is in the slice report (`grams`); a full spool is about 1000 g.

Go back to the owner only when nothing loaded can do the job safely. Say which filament to load, in one line.

## 3. Send it

1. Write the design as `.scad` or `.stl`. Millimetres, flat on the bed, no larger than 180 x 180 x 180. Turn or split the part so that it prints without supports. If that cannot be done, add `"supports": "auto"` to the job file.
2. Put the design in `Inbox`.
3. Then put the job file beside it, named `<job_id>.json`. Every print gets a `job_id` that is not in `STATUS.txt` yet, also a repeat.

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

- `source_file` is the exact name of the design.
- `mode` is `lan_dev_direct` to print, `dry_run_fallback` to check and slice only.
- `filament.type` is the first word `STATUS.txt` gives for the slot, and `target_slot` is that slot.
- The last two lines are optional. So is `"brim": "outer"`, a flat rim that helps a tall or narrow part hold on to the plate. Ariadne adds that rim by itself when the foot is small.
- **Never stand a part on a tip, a ball or a thin edge.** The part comes loose halfway and the rest is printed as loose strands. Give it a wide flat base, turn it over, or split it into pieces that each lie flat, with a peg and hole to join them. `tests/fixtures/spinning_top.scad` shows how. Ariadne refuses a part that cannot stand and gives the size of its foot.

## 4. Read the answer

Look at `STATUS.txt` once, about five minutes later. Do not keep checking after that.

| The job's line says | What to do |
|---|---|
| waiting: next in line, or the printer is busy | Nothing. It prints by itself. |
| waiting: a slot is empty or holds something else | Choose again from what is loaded and send a new job that replaces this one. |
| REFUSED | Fix the reason and send a new job that replaces this one. For `would come loose`, change the design, not the job file. |
| printing, printed | Tell the owner in a line. |
| FAILED | Its plate is already in the basket. Change what caused it (a wider base, a brim, another filament) and send it once more under a new number. Failed twice: tell the owner. |
| ended, but the camera could not look | Ask the owner to look in the basket. Do not send it again before that. |
| anything, while `Ariadne is` says stopped | Tell the owner what `Needs a person` says. Nothing prints until then. |

If the line `Needs a person` says something, pass it on in one line. Ariadne has already sent it to the owner's phone.

**To replace a job** that has not started, send the corrected one under a new `job_id` with `"replaces": "PRT-010"` in it. **To take a job back,** delete its job file from `Inbox` before it starts.

After 20 minutes a refused job, or one that waits for filament, goes to the owner's phone. Put it right before then.

## Never

- Never touch the printer, the settings or live mode to get a job going.
- Never send a job again because it is slow.
