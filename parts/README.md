# Parts for the setup

Printed parts that help Ariadne. `deploy/setup.sh trial parts/<folder>` slices a set and sends nothing. To print one, copy the designs and then the job files into `Inbox`. Only the boat has been printed so far.

## toy-boat-whale: two plates

A small harbor boat and a round whale, one to a plate, for the first real run of a set from start to end. Original designs, each in one piece with a wide flat foot, no supports and nothing small that could break off.

- Size: boat 72 x 34 x 34 mm, whale 78 x 49 x 24 mm, PLA.
- Both ask for yellow, so both print from one slot and no color changes between the plates. A change of color is one more load and unload in the print head, which is where the last tries jammed.
- Needs the plate on the bed and two spares: one for the second toy, one in case a plate fails.

## plate-rack: ready to print, two plates

Two equal rails that hold up to five build plates on edge. They keep the used and spare plates in one place and unbent, so that reloading is one trip. Bent plates are a reason other owners of plate changers give for plates that get stuck on their way out.

- Place: a shelf or table away from the printer, with the rails 10 to 14 cm apart. Plates stand in the slots across both rails. The holes take two screws each if it goes on a shelf.
- Size: 170 x 30 x 23 mm each, flat foot, no supports, PLA.
- Nothing had to be measured. The slots are 4 mm at the bottom and 11 mm at the top, much wider than a plate.

## drop-rails: measure first

On December 31 an old plate came to rest on the printer's front ramp after a swap instead of falling into the basket. Ariadne now looks for that and pushes once. These two rails take on what comes after the ramp: they stand on the bench right in front of it and lead the plate down past the edge, so that it cannot stop on the bench or catch its edge. A plate held back by the ramp itself they do not free.

They slice only once these two are filled in at the top of both `.scad` files. Measure with the printer idle and nothing about to print:

1. `ramp_height`: from the bench up to the lowest point of the ramp's front edge.
2. `to_edge`: from the ramp's front edge straight forward to the edge of the bench.

Look at three more things, since the drawing cannot know them:

- how far apart the rails go: the inside of the two walls about 6 mm wider than a plate
- whether the bed, or a plate on it, reaches past the ramp at its most forward point; if so, `gap` must be larger
- whether the rails show in the plate camera's picture of the front. If they do, teach that view again (`plate reference front`) and prove it before anything prints

If the design refuses with "too close to the edge", the plate already drops clear and no rails are needed. If it says "only N degrees steep", moving the printer closer to the edge of the bench helps more than any part. The job files ask for PLA; PETG, which bends before it breaks, is better when some is loaded. Fix them to the bench with strong tape or screws. They stand lower than the ramp, so a plate always steps down onto them.

## articulated-toys: print-in-place flexi toys

Three original parametric OpenSCAD print-in-place articulated toys designed for toddlers (chunky segments >= 32 mm, captive horizontal-bar hinges that cannot pop apart, no sharp spikes or small break-off pieces, zero supports, flat on Z=0, parametric `clearance = 0.35` mm for the A1 mini at 0.2 mm layers).

- **TOY-3 (Articulated caterpillar)** and **TOY-4 (Articulated whale)**: a two-plate set (`articulated-toys`) in blue PLA so both print from one slot without a color change.
- **TOY-5 (Flexi dinosaur)**: standalone job in red PLA.
- All three set `"brim": "none"`. A brim would glue the links to each other, and a plate that failed is otherwise sliced again with one. Every link stands on a wide foot of its own, so none is needed. Keep this in any jointed design.

## tube-tool: ready to print

Gets a broken piece of filament out of a feed tube, the way Bambu describes it: a length of good filament pushes the piece out of the far end. The squeeze grip holds the filament and lets go by itself; the guide sits on the end of the tube and keeps the filament from bending. The flat tool with the open sleeve releases the collar that holds the tube. Do it with the printer idle.

1. Take the tube off at both ends. Slide the open sleeve round the tube from the side, sleeve pointing at the connector. Push the tube in a little, press the black collar down with your thumb close to the sleeve, and pull the tube out with the other hand. At the print head, come in from the outside corner.
2. Cut the end of about 1 m of spare filament square. Thread it through the hole at the back of the grip and out between the jaws.
3. Push the tube into the narrow end of the guide, and the filament into the wide end.
4. Squeeze, push in about an inch, let go, slide the grip back, and repeat until the broken piece drops out of the far end.

If the piece is in the hub where the four tubes meet, take the tubes off there and push straight into the hub the same way. No metal rods: they scratch the lining of the tube.

- Size: 92 x 79 x 32 mm for all three pieces, PLA. Made for tube of 4 mm outside and 2.5 mm inside. The thin sleeve is sized from a photo of the hub, where the tubes stand about 6 mm apart; `wall` and `slot` change it.

## corner-stops: ready to print

Four stops that hold the printer where it stands, so that a nudge does not mean teaching the plate check again. Push one up against each corner of the base and fix it with strong double-sided tape or two screws. Move nothing while doing it. At the front, leave a stop off if a plate on its way out would touch it. Nothing had to be measured.

- Size: 142 x 142 x 16 mm for all four, PLA.

## drawer-labels: ready to print

Eleven labels, 1A to 6A and 1B to 5B, 54 x 22 x 3 mm each, flat backs for tape. A paint marker drawn over the raised letters makes them stand out.

- Size: 168 x 97 x 3 mm for all, PLA.

## battery-brackets: ready to print

Wall brackets for Ryobi 18V ONE+ batteries, two to a battery. The stem hangs between the two and the shoulders rest on them; the arms climb a little, so that the battery leans to the wall. Nothing had to be measured: screw the first bracket to a stud or board, hold a battery against it, and mark the second one with a few millimetres to spare.

- Size: 145 x 145 x 16 mm for four, which hold two batteries. PLA; not for a place that gets hot, such as a car or a window in the sun.

## switch-extender: ready to print

A slide that hangs 11 cm below a light switch and moves its lever. For the toggle kind with a small lever, not the flat rocker kind. Switch the breaker off first. Take out the cover plate's two screws, put the slide in the guide and both over the lever, and put the same two screws back through the guide; if they no longer bite, use screws 1/4 inch longer. Nothing small can come off. It fits beside another switch in the same box.

- Size: 118 x 175 x 9 mm for two sets, PLA.

## downspout-adapter: ready to print, needs PETG

From a 2 x 3 inch downspout to 4 inch drain pipe. The downspout goes into the top and the round end goes into the pipe. Two holes take the downspout's own short screws. For a 3 x 4 inch downspout, change the two `spout_` sizes.

- Size: 110 x 110 x 132 mm, PETG, because PLA goes soft in the sun.

## hose-guide: ready to print, needs PETG

Two smooth posts on spikes for the corners of garden beds, so that a dragged hose slides round them. Push the spike through the post into soft ground, or use 1/2 inch rebar in the same hole. Keep them inside the bed, where no mower drives.

- Size: 168 x 117 x 56 mm for two, PETG.

## paver-spacers: ready to print

Twelve spacers to use again and again. One end is 3 mm, the other 4.8 mm, the widest joint the paver makers' guide allows. On a curve, set the narrow end at the inside edge; if the wide end drops in loose at the outside edge, that paver needs a cut. Pull them out before the joint sand goes in.

- Size: 130 x 152 x 14 mm for all, PLA.

## heater-knob: measure first

The heater lever knob of a Triumph Spitfire MkIV or 1500, as a test fit before paying for metal ones. No source gives the size of the lever, so the design refuses until `lever_wide` and `lever_thick` are filled in at the top of the file. It then makes three: one dot is the tightest, three dots the loosest. The old grub screw goes in the side.

- Size: 82 x 13 x 21 mm for three, PLA.
