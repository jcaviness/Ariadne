// Light switch extender for a TOGGLE switch: a slide that hangs 11 cm below the switch, so that a small child can push it up and pull it down.
// Two sets on a plate. The guide goes over the switch's own cover plate and is held by the plate's own two screws, so nothing small can come off.
// Standard sizes in millimetres: cover screws 60.3 apart, opening for the lever 10.2 x 23.5. Not for the flat rocker kind.
screws = 60.3;
guide_wide = 37;
guide_long = 82;
base   = 4;      // of the guide, behind the slide
slide  = 4;      // thickness of the slide
body   = 25;     // width of the slide at its back
bevel  = 2.6;    // the edges of the slide slope in by this much, and the rails of the guide hold them
play   = 0.45;   // on each side
drop   = 110;    // from the lever down to the middle of the handle
handle = 36;

module guide() difference() {
    union() {
        linear_extrude(base) offset(r = 3, $fn = 32) offset(delta = -3) square([guide_wide, guide_long], center = true);
        for (s = [0, 1]) mirror([s, 0, 0]) translate([0, guide_long / 2 - 3, base - 0.01]) rotate([90, 0, 0]) linear_extrude(guide_long - 6)
            polygon([[body / 2 + play, 0], [guide_wide / 2, 0], [guide_wide / 2, slide + 0.6], [body / 2 + play - bevel, slide + 0.6], [body / 2 + play - bevel, slide + 0.3], [body / 2 + play, slide + 0.3 - bevel]]);
    }
    translate([-6.5, -13, -1]) cube([13, 26, 20]);
    for (y = [-screws / 2, screws / 2]) translate([0, y, -1]) { cylinder(d = 4.2, h = 20, $fn = 32); translate([0, 0, 1.6]) cylinder(d1 = 4.2, d2 = 9, h = 2.4, $fn = 32); translate([0, 0, 3.99]) cylinder(d = 9, h = 20, $fn = 32); }
}

// Lies on its back. The lever goes through the window in the middle; the two long slots let a screwdriver reach the cover screws.
module slider() {
    top = screws / 2 + 17;
    difference() {
        union() {
            translate([0, top, 0]) rotate([90, 0, 0]) linear_extrude(top + drop - 8)
                polygon([[-body / 2, 0], [body / 2, 0], [body / 2, slide - bevel], [body / 2 - bevel, slide], [-body / 2 + bevel, slide], [-body / 2, slide - bevel]]);
            translate([0, -drop, 0]) { cylinder(d = handle, h = slide, $fn = 72); translate([0, 0, slide - 0.01]) difference() { cylinder(d1 = handle, d2 = handle - 2, h = 2, $fn = 72); translate([0, 0, -1]) cylinder(d = handle - 8, h = 5, $fn = 72); } }
        }
        translate([-5.9, -6, -1]) cube([11.8, 12, 20]);
        for (y = [-screws / 2, screws / 2]) hull() for (k = [-8, 8]) translate([0, y + k, -1]) cylinder(d = 10, h = 20, $fn = 32);
        translate([0, -drop, -1]) cylinder(d = 22, h = 20, $fn = 48);
    }
}

for (i = [0, 1]) translate([i * (handle + 4), 0, 0]) slider();
for (i = [0, 1]) translate([2 * (handle + 4) + 1, 6 - i * (guide_long + 4), 0]) guide();
