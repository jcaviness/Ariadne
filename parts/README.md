# Parts for the setup

Printed parts that help Ariadne. `deploy/setup.sh trial parts/<folder>` slices a set and sends nothing. To print one, copy the designs and then the job files into `Inbox`. None of them has been printed yet.

## plate-rack: ready to print, two plates

Two equal rails that hold up to five build plates on edge. They keep the used and spare plates in one place and unbent, so that reloading is one trip. Bent plates are a reason other owners of plate changers give for plates that get stuck on their way out.

- Place: a shelf or table away from the printer, with the rails 10 to 14 cm apart. Plates stand in the slots across both rails. The holes take two screws each if it goes on a shelf.
- Size: 170 x 30 x 23 mm each, flat foot, no supports, PLA.
- Nothing had to be measured. The slots are 4 mm at the bottom and 11 mm at the top, much wider than a plate.
- It is also the first real set of two plates (`"set"` in the job files), so it tests that on the printer.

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
