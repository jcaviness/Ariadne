# Printing something with Ariadne

For the AI that is asked "print me X". Do all of it yourself. The owner does not want to choose filament, name slots or relay errors.

Ariadne is the program that prints. It has no AI in it: it checks a job, slices it, makes sure the plate is clear, prints, and swaps the plate afterwards. The part ends up in a basket. You design the part, choose the filament and read the answers.

This page and `STATUS.txt` lie in the print folder, beside `Inbox`, `Sliced` and `Done`. Ariadne writes both. Do not edit them.

## 1. Read STATUS.txt

It says what is loaded in each filament slot, how many spare plates are left, and how each job and each set of plates is doing. A slot marked SKIPPED did not feed; Ariadne leaves it out until another spool is in it. If it is more than two hours old, Ariadne is not running: tell the owner that, and send the job anyway.

## 2. Choose the filament

You choose the type and, if it matters, the color. Ariadne then picks the slot from what is loaded, and writes down which one and why. Do not name a slot, and do not default to slot 1.

- **PETG** for anything that gets warm, stays outdoors or in a car, holds weight, or has to bend and snap.
- **PLA** for everything else: indoor parts, holders, toys, decoration.
- PLA for a part that would be better in PETG is fine when a failure would only be a nuisance. Say so in your answer.
- **Color:** put the one asked for in `filament.color`, as an everyday word (`"blue"`) or `"#1E88E5"`. The nearest one loaded is taken. Leave it out when no color was asked for. Add `"color_only": true` only when the owner insists on that color: the job then waits when nothing like it is loaded. A color is never a reason to ask, unless the owner named one and nothing like it is loaded.
- **Which slot Ariadne takes:** the right type, then the nearest color, then the slot the rest of the set used, then one with enough left, then the one used least so far. How much is left shows only for some spools.
- `"ams_lite": { "target_slot": 3 }` ties a job to one slot. Use it only when the owner points at a spool: nothing else is tried when that slot runs out.

Go back to the owner only when nothing loaded can do the job safely. Say which filament to load, in one line.

## 3. Send it

1. Write the design as `.scad` or `.stl`. Millimetres, flat on the bed, no larger than 180 x 180 x 180. Turn or split the part so that it prints without supports. If that cannot be done, add `"supports": "auto"` to the job file.
2. When approval gating is on (`ARIADNE_REQUIRE_APPROVAL=true`), put the design and `<job_id>.json` in `Pending/` — never in `Inbox`. Ariadne slices it, writes `pending.json`, and lists it under `WAITING FOR JON'S OK` in `STATUS.txt`. When approval gating is off, put them in `Inbox`.
3. Every print gets a `job_id` that is not in `STATUS.txt` yet, also a repeat. Use `"replaces": "<old_id>"` for redos.
4. Only after Jon says yes in chat, record his approval with the model-agnostic CLI (you can pass several IDs for a batch approval):

```bash
ariadne approve PRT-010 --by "Jon via Claude" --quote "yes print it"
ariadne reject PRT-010 --quote "skip it"
ariadne bump PRT-010
ariadne pending
```

- Approval is bound to the content hash of the job file and its slice. Any edit after approval sends the job back to `pending` for a fresh OK.
- All approvals are appended to `approvals.log` with Jon's exact words; empty quotes are refused.
- Optional `"priority": 10` (integer `-100..100`, default `0`) and `"max_minutes": 90` (can only lower `ARIADNE_MAX_JOB_MINUTES`, never raise it).
- Quiet reporting: tell Jon only when an approved print finishes or fails.

```json
{
  "job_id": "PRT-010",
  "part_name": "Cable clip",
  "source_file": "PRT-010_cable_clip.scad",
  "mode": "lan_dev_direct",
  "filament": { "type": "PLA", "color": "blue" },
  "layer_height_mm": 0.2,
  "infill_pct": 15
}
```

- `source_file` is the exact name of the design.
- `mode` is `lan_dev_direct` to print, `dry_run_fallback` to check and slice only.
- `filament.type` is the first word `STATUS.txt` gives for a loaded slot. `color` is optional.
- The last two lines are optional. So is `"brim": "outer"`, a flat rim that helps a tall or narrow part hold on to the plate. Ariadne adds that rim by itself when the foot is small.
- **Never stand a part on a tip, a ball or a thin edge.** The part comes loose halfway and the rest is printed as loose strands. Give it a wide flat base, turn it over, or split it into pieces that each lie flat, with a peg and hole to join them. `tests/fixtures/spinning_top.scad` shows how. Ariadne refuses a part that cannot stand and gives the size of its foot.

### A test print

When the owner or a check only needs something printed, print a small toy, never a plain block. The rules above still hold: a wide flat base, no supports.

A toy with joints that prints in one piece also needs `"brim": "none"` in its job, or the rim glues the links together, and a wide flat foot under every link. `parts/articulated-toys` has three to copy.

### Something that needs several plates

Send one design and one job per plate, each with its own `job_id`, and tie them together with `set`:

```json
"set": { "id": "plate-rack", "plate": 1, "of": 2 }
```

- `id` is the same in every job of the set and new for each set. `of` is the number of plates, 2 to 20. Give each plate its own number.
- Put as much on each plate as fits well, with small parts apart from tall ones.
- Send all of them at once. Nothing prints until every plate has been accepted; then they print one after the other in one color. Each needs a spare plate, and one more in case a plate fails. With fewer loaded, Ariadne prints what it can and says that it waits for plates.
- `parts/toy-boat-whale` in the code is a set of two that you can copy.

When a plate fails, it goes into the basket like any other, the other plates go on, and Ariadne prints the failed one once more at the end with a rim around its foot. Do not send it again yourself while its line says that. Two failed plates in a row stop everything, because then it is the printer or the filament.

## 4. Read the answer

Look at `STATUS.txt` once, about five minutes later. Do not keep checking after that.

| The job's line says | What to do |
|---|---|
| waiting: next in line, or the printer is busy | Nothing. It prints by itself. |
| waiting: no slot holds what it needs | Choose again from what is loaded and send a new job that replaces this one. |
| waiting for the other plates of its set | Send the missing ones. A refused one is replaced under a new `job_id` with the same `set`. |
| REFUSED | Fix the reason and send a new job that replaces this one. For `would come loose`, change the design, not the job file. |
| printing, printed | Tell the owner in a line. |
| ended, but the camera could not look | Ask the owner to look at the part in the basket. Everything waits until they press Resume. If the part is bad, send a new job for it. |
| FAILED, will be printed again | Nothing. It is a plate of a set, and Ariadne does it. |
| FAILED | Its plate is already in the basket. Change what caused it (a wider base, a brim, another filament) and send it once more under a new number. Failed twice: tell the owner. |
| ended, but the camera could not look | Ask the owner to look in the basket. Do not send it again before that. |
| anything, while `Ariadne is` says stopped | Tell the owner what `Needs a person` says. Nothing prints until then. |

`Done/<job_id>.result.json` holds the rest: how it ended and why, the slot it was printed from and why that one, minutes and grams. Under `SETS OF PLATES`, `STATUS.txt` says how many plates of a set came out.

If the line `Needs a person` says something, pass it on in one line. Ariadne has already sent it to the owner's phone.

**To replace a job** that has not started, send the corrected one under a new `job_id` with `"replaces": "PRT-010"` in it. **To take a job back,** delete its job file from `Inbox` before it starts.

After 20 minutes a refused job, or one that waits for filament, goes to the owner's phone. Put it right before then.

## Never

- Never touch the printer, the settings or live mode to get a job going.
- Never send a job again because it is slow.
