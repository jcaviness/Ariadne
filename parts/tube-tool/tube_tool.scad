// Tube clearing tool: a squeeze grip and a tube guide, for pushing a broken piece of filament out of a feed tube with a length of good filament.
// The grip closes on the filament like tongs and lets go by itself, so the filament goes in by short strokes. The guide sits on the end of the tube
// and holds the filament straight where it would bend. Plastic only: a metal rod would scratch the lining of the tube.
// Sizes in millimetres, from Bambu's own page for the A1 mini: tube 4 outside and 2.5 inside. Filament 1.75.
filament = 1.75;
tube     = 4;      // outside of the tube

tall   = 14;       // of the grip, as printed
long   = 92;       // of the grip
hand   = 30;       // across the two arms, in the palm
arm    = 5;        // thickness of an arm
rest   = 3.2;      // the jaws stand this far apart when nobody squeezes, so the filament slides freely
jaw    = 22;       // length of the jaws
groove = 0.9;      // depth of the groove in each jaw

// One arm with its jaw, above the middle line. The filament runs along the middle line, halfway up.
module half() {
    difference() {
        union() {
            linear_extrude(tall) difference() {
                union() {
                    // the arm, from the bow at the back to the jaw at the front
                    hull() { translate([hand / 2, hand / 2 - arm / 2]) circle(d = arm, $fn = 32); translate([long - 20, hand / 2 - arm / 2]) circle(d = arm, $fn = 32); }
                    hull() { translate([long - 20, hand / 2 - arm / 2]) circle(d = arm, $fn = 32); translate([long - jaw + 3, rest / 2 + 4]) circle(d = 6, $fn = 32); translate([long - 4, rest / 2 + 4]) circle(d = 6, $fn = 32); }
                    translate([long - jaw, rest / 2]) square([jaw, 5]);
                }
            }
        }
        // the groove, with ribs across it that bite
        translate([0, rest / 2, tall / 2]) rotate([0, 90, 0]) rotate(45) cube([groove * sqrt(2), groove * sqrt(2), 400], center = true);
        // a lead-in, so that the filament finds the groove
        for (x = [long - jaw, long]) translate([x, rest / 2, tall / 2]) rotate([0, 90, 0]) cylinder(d1 = x == long ? 1 : 6, d2 = x == long ? 6 : 1, h = 4, center = true, $fn = 24);
    }
    // ribs across the groove: they touch the filament first and bite
    for (x = [long - jaw + 4 : 2 : long - 4]) translate([x, rest / 2 + 0.4, tall / 2 - 2]) cube([0.9, 1, 4]);
}

module grip() {
    half();
    mirror([0, 1, 0]) half();
    // the bow: the spring that opens the tongs again
    difference() {
        linear_extrude(tall) difference() {
            translate([hand / 2, 0]) circle(d = hand, $fn = 96);
            translate([hand / 2, 0]) circle(d = hand - 2 * arm, $fn = 96);
            translate([hand / 2, -hand]) square([hand, 2 * hand]);
        }
        // the filament leaves through the back of the bow
        translate([-1, 0, tall / 2]) rotate([0, 90, 0]) cylinder(d = 4, h = hand / 2, $fn = 24);
    }
}

// Stands on its wide mouth. The tube goes into the top.
module guide() {
    mouth = 12; foot = 28; high = 32; deep = 12;
    difference() {
        union() {
            cylinder(d = foot, h = 4, $fn = 64);
            translate([0, 0, 4]) cylinder(d1 = 20, d2 = 13, h = high - 4, $fn = 64);
        }
        translate([0, 0, -0.01]) cylinder(d1 = mouth, d2 = filament + 0.75, h = 9, $fn = 48);
        cylinder(d = filament + 0.75, h = high, $fn = 24);
        translate([0, 0, high - deep - 1]) cylinder(d1 = filament + 0.75, d2 = tube + 0.3, h = 1, $fn = 32);
        translate([0, 0, high - deep]) cylinder(d = tube + 0.3, h = deep + 1, $fn = 32);
        translate([0, 0, high - 1.5]) cylinder(d1 = tube + 0.3, d2 = tube + 3, h = 1.51, $fn = 32);
    }
}

grip();
translate([54, hand / 2 + 18, 0]) guide();
