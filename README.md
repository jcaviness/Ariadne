# Ariadne

Prints jobs on a Bambu Lab A1 mini by itself. A job lands in a Drive folder, gets checked and sliced, and prints once a camera shows the plate is clear. If the plate is not clear, the PlateCycler C1M swaps it and the job prints on the new one.

No cloud printing, no outside AI and no npm packages. It needs Node 20+, `ffmpeg`, `openscad`, `rclone` and OrcaSlicer.

## What happens on each pass

A systemd timer runs `ariadne tick` every two minutes.

1. Follow the print or plate swap already under way.
2. Read new jobs from `Inbox`, check them, slice them, and save the result in `Sliced`.
3. Check the printer: idle, no errors, bed cool, right nozzle, right filament in the slot.
4. Look at the plate with the camera.

| Plate looks | What Ariadne does |
| --- | --- |
| clear | prints |
| not clear, seen twice | swaps the plate once, looks again, then prints on the new one |
| unsure, dark, camera moved or offline | nothing; it waits and sends an alert |
| still not clear after a swap | stops until someone presses Resume |

It never swaps while a print is running or paused, with a warm bed, with no plates left, with a changed swap file, or when the printer has lost its position. Homing onto a finished part would crash the nozzle, so that last one always needs a person.

A start command is sent once. If the reply is lost, Ariadne watches what the printer does and never sends it again.

## Set up

Needs a Linux server with Node 20 or newer and git. Everything goes in your own home folder: no root, and no package on the machine is added or updated.

```sh
git clone https://github.com/jcaviness/Ariadne ~/ariadne && cd ~/ariadne
deploy/setup.sh check      # looks, changes nothing
deploy/setup.sh install    # missing programs, OrcaSlicer, and the timer in test mode on ~/ariadne-jobs
deploy/setup.sh trial      # slices the test top with the real slicer, sends nothing
```

Type the logins yourself, in a terminal on the server. Codes and passwords stay hidden and go only into `~/.config/ariadne/ariadne.env`:

```sh
deploy/setup.sh connect printer
deploy/setup.sh connect camera
deploy/setup.sh connect home
deploy/setup.sh connect drive
```

`deploy/setup.sh remove` takes the timer out again.

`ariadne doctor` says what works and what is missing. It sends nothing that heats or moves the printer.

### Home Assistant

The printer, plate and picture entities create themselves over MQTT on the first pass once the `ARIADNE_HA_MQTT_*` lines are filled in. `ha/ariadne.yaml` adds the phone alert, and its first lines say how to load it.

### Teach it the plate

1. Take at least 3 pictures of the empty plate in day and night light: `ariadne plate reference plate a.jpg b.jpg c.jpg --corners x,y x,y x,y x,y`. Corners are fractions of the picture, 0 to 1.
2. Put other pictures in `check/clear` (5 or more) and `check/occupied` (10 or more, with the darkest filament and the smallest part you print).
3. `ariadne plate prove check`. One part mistaken for a clear plate fails it, and live printing stays off until it passes.

Pictures from the printer's own camera, with names starting `printer`, can be added the same way as a second view.

### Turn on the plate changer

Save the maker's swap G-code on the server, run `ariadne swapfile <file>`, and put the fingerprint it prints in the env file. Watch the first swap in person. Then set `ariadne plates <number>`.

## Not built

Nothing watches for a failed print while it runs. The printer's own detection still applies.

## Tests

`npm test` uses a pretend printer and drawn camera pictures. `ARIADNE_STANDINS=1 npm test` also runs a real MQTT broker and FTPS server on this machine.
