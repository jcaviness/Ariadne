# Ariadne

Prints jobs on a Bambu Lab A1 mini by itself. A job lands in a Drive folder, gets checked and sliced, and prints once a camera shows the plate is clear. At the end of each print the PlateCycler C1M drops the plate, part and all, into a basket and puts a new one on, also when the print failed, so nobody has to reach into the printer. While a job prints, a detector on the same machine watches for loose strands.

No cloud printing and no outside AI. It needs Node 20+, `ffmpeg`, `openscad`, `rclone` and OrcaSlicer, and no npm package but the one that runs the detector.

How to get a part printed is in `PRINTING.md`, how to work on the code in `AGENTS.md`, and what comes next in `ROADMAP.md`.

## What happens on each pass

A systemd timer starts `ariadne tick` every two minutes. While a print runs, that one start keeps going, pass after pass with a few seconds in between, until the print and its plate swap are over. Settings are read again for each pass, and a command typed by hand gets its turn between two passes.

1. Follow the print or plate swap already under way, and watch a running print for about a minute and a half.
2. Read new jobs from `Inbox`, check them, slice them, and save the result in `Sliced`.
3. Check the printer: idle, no errors, right nozzle, and a slot with the right filament.
4. Look at the plate with the camera.
5. Bring `STATUS.txt` in the print folder up to date: what is loaded, plates left, and how each job is doing.

| Plate looks | What Ariadne does |
| --- | --- |
| clear | prints |
| not clear, seen twice | swaps the plate once, looks again, then prints on the new one |
| unsure, dark, camera moved or offline | nothing; it waits and sends an alert |
| still not clear after a swap | stops until someone presses Resume |

The printer is checked again right before a start command goes out. It never swaps while a print is running or paused, with an error on the printer, with no plates left, or with a changed swap file.

### How a plate is swapped

**At the end of each print.** With the changer on and a spare plate loaded, the approved swap moves are added to the end of the print's own file. The print finishes, stands still for 80 seconds while the camera takes its last look, and then the same file swaps the plate. The motors are still on, so the printer knows its position. Nothing waits for the bed to cool: on a warm plate the part stays stuck while it drops, and the next print starts sooner. This happens whether the print is good or failed, and also when the camera is down or cannot tell: the job then reads as not looked at, the part is in the basket, and nothing else starts until someone has looked at it and presses Resume. It never counts as printed. A look that runs into the swap is thrown away. A spare counts as used once the file has run to its end. One case stops the file before its swap: the plate looks empty, so the part may hang on the print head.

If the printer takes the file and is never seen running it within three minutes, nothing counts as printed, no spare as used, and everything stops with an alert. That happened here with files that held only a swap, and the printer then ignored later jobs too until it was switched off and on. If the print ends but the swap has not after ten minutes, an alert goes out and nothing else starts.

**After every swap** the camera looks twice before anything else may start. First at the front of the printer: is the old plate really gone? If it is still there, the bed pushes slowly forward and back once, and the camera looks again. (The front check and this push follow one swap where the old plate stayed on the front ramp. The same move done by hand tipped it into the basket. Ariadne has done the push once by itself, on a false alarm, so whether it frees a stuck plate is still open.) Still there, or the camera cannot tell: it stops and sends an alert. Then at the bed: is the new plate there and clear?

**By itself,** for a plate that no print took away, or after a paused print was stopped. The moves go to the idle printer directly, in short pieces with a look at the printer before each. (The printer accepts a file that holds only a swap and then never runs it.) The spare counts as used once the camera has seen that plates moved.

**When the printer has lost its position,** about 20 minutes after a print or after a power cut. Its own homing would press the nozzle down onto the part. So it lifts the head, finds X and Y, goes to the back left corner, and touches down there, but only if the camera shows that corner empty. Then the swap follows. No heat is used. If the corner is not empty, cannot be seen or was never taught, or an axis is not found, it stops and says so. Once anything has moved, a fault is never tried again by itself.

A swap truly cannot be done when no spare plate is left, the printer shows an error, a part may hang on the print head, or the position is lost and that corner is covered.

A job that arrives while Ariadne is in test mode stays a test. To print it after going live, send it again under a new number.

A start command is sent once. If the reply is lost, Ariadne watches what the printer does and never sends it again.

A job whose filament is not loaded lets the others go first. A refused job, or one that waits for filament, is left to whoever sent it for 20 minutes; after that it goes to the phone as well. Everything else that needs a person goes there at once.

### What it does about a failing print

Live printing needs the detector; without it nothing prints. It is the trained model that the [Obico](https://github.com/TheSpaghettiDetective/obico-server) project gives away, run on this machine's processor: no account, no graphics card, no outside service. Every pass it looks at ten camera pictures over a minute and a half, each cut into twelve close-ups that overlap, and compares them with what this camera usually sees. The next pass follows within seconds. In the last minutes of a print it takes one look at a time, so that it does not miss the end.

| It sees | What Ariadne does |
| --- | --- |
| what looks like some loose strands | sends an alert, the print goes on |
| a lot of them | pauses the print, once, and sends an alert |
| paused, and they are still there on the next pass | stops the print, swaps the plate, and goes on with the next job |
| the print has ended, and loose strands are on the plate | counts it as failed, although the printer says it finished; its plate goes into the basket |
| the print has ended, and the plate looks empty | counts it as failed and stops, since the part may hang on the print head |
| the print has ended, but the light, camera or detector is down | sends an alert; the plate goes, and the job reads as not looked at |
| two failed prints in a row | stops, since it is probably the printer or the filament |
| nothing, because the camera or detector is down | says that this print is not being watched, the print goes on |

A paused print is stopped only with the changer on, a spare plate loaded and the strands still in view. Otherwise it stays paused: resume it on the printer to go on, and Ariadne leaves it alone from then on. A print that is stopped on the printer stops Ariadne too, until someone presses Resume. The detector knows strands. A part that comes loose in one piece but stays on the plate, or a poor surface, it does not see.

A part that stands on too small a foot is the usual reason a print comes loose, so that is checked before slicing (`footing` in `src/mesh.js`): a small foot gets a flat rim, one that cannot hold gets the job refused with the reason.

### Which filament it takes

A job names the type and, if it matters, a color. The slot is Ariadne's choice (`src/filament.js`): the right type, the nearest color, the slot that the rest of the set used, enough left on it where the printer knows that, then the least used one. The job's result says which slot and why. A job can still name a slot, and then only that one is used.

When a slot runs out, does not feed or gets stuck, the printer pauses and an alert goes out. After five minutes without anyone stepping in, Ariadne stops that print, drops its plate and starts it over from another slot that fits, three times at most. The bad slot is left out until another spool is in it or someone presses Resume. With no other slot that fits, the print stays paused. This has not happened on the real printer yet.

Any other pause is left alone, and the alert names the code the printer gives. Code 1200-8015 means the filament is stuck or broken in the print head: another slot cannot help, and someone has to clear it. This one did happen on the real printer. Before each print Ariadne also asks the printer whether its head still feels filament while no slot is loaded. That is a broken piece the next print would jam on, so it waits and says so.

### Prints that need several plates

Each plate is a job of its own, and `set` in the job files ties them together (`src/sets.js`). A set starts once all its plates are accepted, and prints in order from one color.

| In the middle of a set | What Ariadne does |
| --- | --- |
| a plate fails | its plate goes into the basket, the others go on, and it is printed once more at the end with a rim around its foot |
| it fails again | the set ends without it, and the alert says which plate is missing |
| two plates in a row fail | stops, since it is probably the printer or the filament |
| the changer runs out of plates | waits, and goes on where it was once there are new ones |

At the end one message says how many plates came out. A set has not been printed on the real printer yet.

### Parts that help it

`parts/` holds things to print for the setup itself, with a note on what each one is for.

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

The printer, plate and picture entities create themselves over MQTT on the first pass once the `ARIADNE_HA_MQTT_*` lines are filled in. Without a broker login, `ARIADNE_HA_URL` and `ARIADNE_HA_TOKEN` do the same through Home Assistant's web address, except that the plate count is then set with `ariadne plates`. The MQTT route does not encrypt what it sends, its login included, so use it only with a broker on the same machine or your own home network; otherwise use the web address. The entities turn unavailable when Ariadne has not reported for half an hour. `ha/ariadne.yaml` adds the phone alert, and its first lines say how to load it.

### Teach it the plate

1. `ariadne plate snap <folder> 3` saves pictures from the plate camera. Take at least 3 of the empty plate in day and night light: `ariadne plate reference plate a.jpg b.jpg c.jpg --corners x,y x,y x,y x,y`. Corners are fractions of the whole picture, 0 to 1. The check then zooms in on the plate. The bed slides, so take empty pictures wherever it comes to rest and give each its own corners: where a finished print leaves it (always the same place), and where the plate changer leaves it. A place too far from the first gets its own cut of the picture by itself. Ariadne turns the printer's own light on before it looks and leaves it on, so take every picture with that light on. The light in the room matters too: when an empty plate reads as occupied, add empty pictures in that light. Spare plates can differ in shade, so take empty pictures of each one. Anywhere else reads as unknown and nothing prints.
2. Put other pictures in `check/clear` (5 or more) and `check/occupied` (10 or more, with the darkest filament, one close to the plate's own color, and the smallest part you print). `ariadne plate snap check/occupied 12 15` takes one every 15 seconds while you move parts around.
3. Take the plate off the bed and put 3 or more pictures of that in `check/missing`, in day and night light.
4. `ariadne plate prove check`. One part or bare bed mistaken for a clear plate fails it, and live printing stays off until it passes.
5. With the plate changer on, teach the corner where a lost position is found again: 3 or more pictures of the print head standing over the empty back left corner, `ariadne plate reference corner a.jpg b.jpg c.jpg --corners ...`, with the four corners drawn around that part of the plate only. They need no new proof. Until they are there, a lost position stops a swap.
6. With the plate changer on, teach the front of the printer, where an old plate can get stuck: 3 or more pictures of it empty, with the bed where a swap leaves it, `ariadne plate reference front a.jpg b.jpg c.jpg --corners ...`. Draw the four corners wide around the ramp and the edge that plates drop over, but leave the printer's screen out: it lights up when a print ends, and that once read as a stuck plate. Then prove it: 3 or more other empty pictures as `check/clear/front-*.jpg` and 3 or more with an old plate stuck there as `check/occupied/front-*.jpg`, and `ariadne plate prove check`. Without this proof the plate changer stays off, and with it live printing.

Pictures from the printer's own camera, with names starting `printer`, can be added the same way as a second view.

### Prove the detector on your own camera

The detector works on other people's cameras. That says nothing about yours: on the first real failure here it saw nothing at all, because the plate was too small in the picture. Since then it looks at close-ups. The saved pictures of that failure now score 0.71 to 2.72, and a good print watched from start to end scored 0.45 at most. It has not yet caught a failure while it happened. So live printing stays off until it has told real loose strands from everything else through this camera.

1. Put pictures of loose strands on this printer in `watch/strands` (5 or more). A real failed print is best; a handful of scrap filament on the plate will do.
2. Put pictures with no loose strands in `watch/good` (10 or more): the empty plate, prints under way, and finished parts of all kinds.
3. `ariadne watch prove watch`. It has to see the strands in three of four pictures, and none in any good one.

`ariadne watch <picture...>` only shows the scores: 0 is nothing loose, and the levels in `src/watch.js` start to matter at about 0.4. A change to `src/watch.js`, or to where the plate is in the picture, asks for the proof again.

### Turn on the plate changer

Chitu's free self-test for the A1 mini repeats the swap moves. Save its G-code on the server and run `deploy/setup.sh swap <file>`: it takes the moves out, refuses anything that heats, homes or leaves the printer's range, and saves the fingerprint. Watch the first swap in person, from a distance: whether the printer's Stop button halts moves that were sent directly has not been tried. Then put a soft basket in front, set `ARIADNE_CYCLER_ENABLED=true` and `ariadne plates <number>`.

## Not built

Nothing puts plates back in the changer, loads filament or empties the basket. When the spare plates run out, the last print stays on the printer, and jobs wait and say so. Ariadne is not told about hands in the printer: a waiting job can start within about two minutes of new plates or filament, so send nothing while you reload.

## Tests

`npm test` uses a pretend printer and drawn camera pictures. `ARIADNE_STANDINS=1 npm test` also runs a real MQTT broker and FTPS server on this machine.
