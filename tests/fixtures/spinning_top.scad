// Test top, about 54 x 40 x 27 mm, in two pieces that both lie flat on the plate.
// A top printed standing on its own tip comes loose, and the rest is printed as loose strands. So the tip is a peg of its own:
// press its wide end into the hole under the disc.
$fn = 64;

module disc() {
    difference() {
        union() {
            cylinder(h = 6, d = 40);
            translate([0, 0, 6]) cylinder(h = 4, d1 = 40, d2 = 14);
            translate([0, 0, 9]) cylinder(h = 16, d1 = 9, d2 = 7);
            translate([0, 0, 25]) cylinder(h = 2, d1 = 9, d2 = 6);
        }
        translate([0, 0, -1]) cylinder(h = 6, d = 8.2);
    }
}

module tip() {
    cylinder(h = 5, d = 8);
    translate([0, 0, 5]) cylinder(h = 4, d1 = 8, d2 = 2);
}

disc();
translate([30, 0, 0]) tip();
