// Plate rack, 2 of 2 equal rails, 170 x 44 x 31 mm. Lies flat, prints without supports.
// Stand the two rails 10 to 14 cm apart and put build plates in on edge, across both rails.
// The slots are 4 mm wide at the bottom and open to 13 mm, so the plate's exact thickness does not matter.
slots  = 5;
pitch  = 32;   // from one plate to the next
long   = slots * pitch + 10;
deep   = 44;
base   = 5;
high   = 26;   // of the fins above the base
bottom = 4;    // slot width at the bottom
top    = 13;   // slot width at the top

function mid(i) = 5 + pitch / 2 + i * pitch;

difference() {
    rotate([90, 0, 0]) translate([0, 0, -deep]) linear_extrude(deep) difference() {
        square([long, base + high]);
        for (i = [0:slots - 1]) translate([mid(i), base]) polygon([[-bottom / 2, 0], [bottom / 2, 0], [top / 2, high + 0.1], [-top / 2, high + 0.1]]);
        // Between two slots the middle is cut out, which saves half the filament.
        for (i = [0:slots - 2]) translate([mid(i) + pitch / 2, base]) polygon([[-9, 0], [9, 0], [4.5, high + 0.1], [-4.5, high + 0.1]]);
    }
    // Two openings in the floor of each gap, for screws if it goes on a shelf.
    for (i = [0, slots - 2]) translate([mid(i) + pitch / 2, deep / 2, -1]) cylinder(h = base + 2, d = 5, $fn = 32);
}
