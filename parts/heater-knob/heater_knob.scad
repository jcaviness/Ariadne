// Knob for the heater lever of a Triumph Spitfire MkIV or 1500 (the lever that carries part 622228 or 622229). A test fit before paying for metal ones.
//
// MEASURE FIRST, in millimetres, with the old knob off. Nothing is made until both are filled in.
lever_wide  = 0;   // the metal lever, the wider way
lever_thick = 0;   // the metal lever, the thinner way

play  = 0.15;      // on each side; raise it if the knob will not go on, lower it if it is loose
deep  = 13;        // how far the lever goes in
wide  = 24;
thick = 13;
long  = 21;

assert(lever_wide > 0 && lever_thick > 0, "measure lever_wide and lever_thick first, and fill them in");
assert(lever_wide + 2 * play <= wide - 6 && lever_thick + 2 * play <= thick - 5, "the lever is too large for this knob: raise wide or thick");

// Three alike, so that one can be tried tighter and one looser. Each stands on the end that faces the dashboard, slot down.
// The dots on top tell them apart: one is the tightest, three the loosest.
module knob(play, dots) difference() {
    hull() {
        for (s = [-1, 1]) translate([s * (wide - thick) / 2, 0, 0]) { cylinder(d = thick - 1.2, h = 0.01, $fn = 64); translate([0, 0, 0.8]) cylinder(d = thick, h = long - 4, $fn = 64); translate([0, 0, long - 0.01]) cylinder(d = thick - 5, h = 0.01, $fn = 64); }
    }
    translate([-lever_wide / 2 - play, -lever_thick / 2 - play, -1]) cube([lever_wide + 2 * play, lever_thick + 2 * play, deep + 1]);
    translate([0, 0, -0.01]) hull() { linear_extrude(0.01) square([lever_wide + 2 * play + 1.4, lever_thick + 2 * play + 1.4], center = true); translate([0, 0, 0.7]) linear_extrude(0.01) square([lever_wide + 2 * play, lever_thick + 2 * play], center = true); }
    // a hole for the original grub screw, which cuts its own thread
    translate([0, 0, deep / 2 + 1]) rotate([90, 0, 0]) cylinder(d = 2.9, h = thick, $fn = 20);
    for (k = [1 : dots]) translate([(k - (dots + 1) / 2) * 5, 0, long - 0.8]) cylinder(d = 2.4, h = 2, $fn = 20);
    // grooves for the fingers
    for (s = [-1, 1], x = [-6 : 3 : 6]) translate([x, s * (thick / 2 + 0.35), long / 2]) cylinder(d = 1.6, h = long - 8, center = true, $fn = 16);
}

for (i = [0, 1, 2]) translate([i * (wide + 5), 0, 0]) knob(play + (i - 1) * 0.1, i + 1);
