# Ariadne

Prints jobs on a Bambu Lab A1 mini by itself. A job lands in a Drive folder, gets checked and sliced, and prints once a camera shows the plate is clear. If the plate is not clear, the PlateCycler C1M swaps it and the job prints on the new one. While a job prints, a detector on the same machine watches for loose strands and pauses a print that is going wrong.

No cloud printing and no outside AI. It needs Node 20+, `ffmpeg`, `openscad`, `rclone` and OrcaSlicer, and no npm package but the one that runs the detector.

How to get a part printed is in `PRINTING.md`, how to work on the code in `AGENTS.md`.

## What happens on each pass

A systemd timer runs `ariadne tick` every two minutes.

1. Follow the print or plate swap already under way, and watch a running print for about a minute and a half.
2. Read new jobs from `Inbox`, check them, slice them, and save the result in `Sliced`.
3. Check the printer: idle, no errors, bed cool, right nozzle, right filament in the slot.
4. Look at the plate with the camera.
5. Bring `STATUS.txt` in the print folder up to date: what is loaded, plates left, and how each job is doing.

| Plate looks | What Ariadne does |
| --- | --- |
| clear | prints |
| not clear, seen twice | swaps the plate once, looks again, then prints on the new one |
| unsure, dark, camera moved or offline | nothing; it waits and sends an alert |
| still not clear after a swap | stops until someone presses Resume |

The printer is checked again right before a start command goes out. It never swaps while a print is running or paused, with a warm bed, with no plates left, with a changed swap file, or when the printer has lost its position. Ariadne's prints end with the motors on and the bed fully forward, so a swap can follow; a power cut or a print started some other way loses the position. Homing onto a finished part would crash the nozzle, so that last one always needs a person.

A job that arrives while Ariadne is in test mode stays a test. To print it after going live, send it again under a new number.

A start command is sent once. If the reply is lost, Ariadne watches what the printer does and never sends it again.

A job whose filament is not loaded lets the others go first. A refused job, or one that waits for filament, is left to whoever sent it for 20 minutes; after that it goes to the phone as well. Everything else that needs a person goes there at once.

### What it does about a failing print

Live printing needs the detector; without it nothing prints. It is the trained model that the [Obico](https://github.com/TheSpaghettiDetective/obico-server) project gives away, run on this machine's processor: no account, no graphics card, no outside service. Every pass it looks at ten camera pictures and compares them with what this camera usually sees.

| It sees | What Ariadne does |
| --- | --- |
| what looks like some loose strands | sends an alert, the print goes on |
| a lot of them | pauses the print, once, and sends an alert |
| a lot of them, and the pause did not take | counts the print as failed and stops: no swap, no next job |
| the print has ended, and loose strands are on the plate or the part is not there | the same, although the printer says it finished |
| the print has ended, but the light, camera or detector is down | waits and sends an alert: not printed, not failed, no swap, no next job |
| loose strands on the plate right before a swap | no swap, stops |
| nothing, because the camera or detector is down | says that this print is not being watched, the print goes on |

While a print is paused nothing else is sent, no swap and no next job. Resume it on the printer to go on, or stop it there: then Ariadne stops too until someone clears up and presses Resume. The detector knows strands. A part that comes loose in one piece but stays on the plate, or a poor surface, it does not see.

A part that stands on too small a foot is the usual reason a print comes loose, so that is checked before slicing (`footing` in `src/mesh.js`): a small foot gets a flat rim, one that cannot hold gets the job refused with the reason.

## Set up

Needs a Linux server with Node 20 or newer and git. Everything goes in your own home folder: no root, and no package on the machine is added or updated.

```sh
git clone https://github.com/jcaviness/Ariadne ~/ariadne && cd ~/ariadne
deploy/setup.sh check      # looks, changes nothing
deploy/setup.sh install    # missing programs, OrcaSlicer, and the timer in test mode on ~/ariadne-jobs
deploy/setup.sh trial      # slices the test top with the real slicer, sends nothing
deploy/setup.sh watch      # the detector for failing prints, about 500 MB
```

Type the logins yourself, in a terminal on the server. Codes and passwords stay hidden and go only into `~/.config/ariadne/ariadne.env`:

```sh
deploy/setup.sh connect printer
deploy/setup.sh connect camera
deploy/setup.sh connect home
deploy/setup.sh connect drive
```

An older Ariadne on the same machine can hand over what it already has saved. This fills only empty settings and shows names, never values:

```sh
deploy/setup.sh adopt < /path/to/older/ariadne.env
```

The printer announces itself on the network every few seconds. This listens for that, fills in its serial number, and corrects the address when the router has given it a new one. If nothing is heard within the time, it looks through this machine's own home network for the printer's status connection and reads the name on its certificate. It sends the printer no command:

```sh
deploy/setup.sh find
```

`deploy/setup.sh remove` takes the timer out again.

`ariadne doctor` says what works and what is missing. It sends nothing that heats or moves the printer.

### Home Assistant

The printer, plate and picture entities create themselves over MQTT on the first pass once the `ARIADNE_HA_MQTT_*` lines are filled in. Without a broker login, `ARIADNE_HA_URL` and `ARIADNE_HA_TOKEN` do the same through Home Assistant's web address, except that the plate count is then set with `ariadne plates`. The entities turn unavailable when Ariadne has not reported for half an hour. `ha/ariadne.yaml` adds the phone alert, and its first lines say how to load it.

### Teach it the plate

1. `ariadne plate snap <folder> 3` saves pictures from the plate camera. Take at least 3 of the empty plate in day and night light: `ariadne plate reference plate a.jpg b.jpg c.jpg --corners x,y x,y x,y x,y`. Corners are fractions of the whole picture, 0 to 1. The check then zooms in on the plate. The bed slides, so take empty pictures wherever it comes to rest and give each its own corners: where a finished print leaves it (always the same place), and where the plate changer leaves it. A place too far from the first gets its own cut of the picture by itself. Ariadne turns the printer's own light on before it looks and leaves it on, so take every picture with that light on. The light in the room matters too: when an empty plate reads as occupied, add empty pictures in that light. Anywhere else reads as unknown and nothing prints.
2. Put other pictures in `check/clear` (5 or more) and `check/occupied` (10 or more, with the darkest filament, one close to the plate's own color, and the smallest part you print). `ariadne plate snap check/occupied 12 15` takes one every 15 seconds while you move parts around.
3. Take the plate off the bed and put 3 or more pictures of that in `check/missing`, in day and night light.
4. `ariadne plate prove check`. One part or bare bed mistaken for a clear plate fails it, and live printing stays off until it passes.

Pictures from the printer's own camera, with names starting `printer`, can be added the same way as a second view.

### Try the detector on your own camera

`ariadne doctor` shows what it sees now. `ariadne watch <picture...>` scores saved pictures: 0 is nothing loose, and the levels in `src/watch.js` start to matter at about 0.4. Put a handful of loose filament strands on the plate, take pictures with `ariadne plate snap`, and see that they score well above the empty plate. Until that has been seen, the detector is known to work on other people's cameras, not on yours.

### Turn on the plate changer

Chitu's free self-test for the A1 mini repeats the swap moves. Save its G-code on the server and run `deploy/setup.sh swap <file>`: it takes the moves out, refuses anything that heats, homes or leaves the printer's range, and saves the fingerprint. Watch the first swap in person. Then set `ARIADNE_CYCLER_ENABLED=true` and `ariadne plates <number>`.

## Not built

Nothing puts plates back in the changer or loads filament. When the spare plates run out, jobs wait and say so.

## Tests

`npm test` uses a pretend printer and drawn camera pictures. `ARIADNE_STANDINS=1 npm test` also runs a real MQTT broker and FTPS server on this machine.
