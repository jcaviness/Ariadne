// Wall brackets for Ryobi 18V ONE+ batteries. Two alike hold one battery upside down: its stem hangs between them and its shoulders rest on them.
// Nothing has to be measured, because the space between the two is set on the wall with a battery in hand. Four make two pairs. Millimetres.
deep  = 70;    // how far the arm reaches out from the wall
rise  = 7;     // the arm climbs this much on the way out, so that the battery leans to the wall and cannot slide off
wide  = 16;    // of the arm; printed lying on its side, so the layers run along the arm and it cannot split
above = 24;    // of the back, above the arm
below = 46;    // of the back, below the arm
back  = 7;
arm   = 8;

module bracket() difference() {
    linear_extrude(wide) offset(r = 1, $fn = 24) offset(delta = -1) {
        translate([0, -below]) square([back, below + above]);
        polygon([[0, -arm], [deep, rise - arm], [deep, rise], [0, 0]]);
        // the brace under the arm
        difference() { polygon([[0, -below + 14], [0, -2], [deep, rise - 2], [deep, rise - arm]]); polygon([[back, -below + 27], [back, -arm + 0.7], [deep - 24, -arm + 4.5]]); }
    }
    for (y = [above - 9, -below + 8]) translate([-1, y, wide / 2]) rotate([0, 90, 0]) {
        cylinder(d = 4.8, h = 40, $fn = 24);
        translate([0, 0, 1 + back - 2.8]) cylinder(d1 = 4.8, d2 = 10, h = 2.81, $fn = 32);
    }
}

for (i = [0, 1], j = [0, 1]) translate([i * (deep + 5), j * (above + below + 5), 0]) bracket();
