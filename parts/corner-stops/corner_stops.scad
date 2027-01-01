// Corner stops, four alike: one against each corner of the printer's base, so that a nudge cannot move the printer and the plate check keeps its view.
// Nothing has to be measured: each stop is pushed up against its corner and fixed there. Millimetres.
reach = 46;    // of each side, along the base
high  = 16;    // stays low, out of the way of a plate that leaves at the front
wall  = 6;
foot  = 17;    // the flat outside the wall, for tape or a screw
thick = 3.6;
relief = 9;    // the inner corner is cut out this far, so that a rounded corner of the base sits on the two sides

module stop() {
    difference() {
        union() {
            linear_extrude(thick) offset(r = 3, $fn = 32) offset(delta = -3) difference() {
                translate([-wall - foot, -wall - foot]) square(reach + wall + foot);
                square(reach + 1);
            }
            linear_extrude(high) difference() {
                translate([-wall, -wall]) offset(r = 2, $fn = 32) offset(delta = -2) square(reach + wall);
                square(reach + 1);
            }
            // ribs from the foot to the wall
            for (m = [0, 1]) mirror(m ? [1, -1, 0] : [0, 0, 0]) for (x = [3, reach - 7]) translate([x + 4, -wall, 0]) rotate([0, -90, 0]) linear_extrude(4) polygon([[0, 0.5], [0, -foot + 4], [thick, -foot + 4], [high - 2, 0.5]]);
        }
        translate([0, 0, -1]) cylinder(r = relief / 2, h = high + 2, $fn = 48);
        // one screw in each side, for wood; strong double-sided tape under the foot does as well
        for (m = [0, 1]) mirror(m ? [1, -1, 0] : [0, 0, 0]) translate([reach / 2 - 1, -wall - foot / 2, -1]) { cylinder(d = 4.6, h = 10, $fn = 32); translate([0, 0, 1 + thick - 2.2]) cylinder(d1 = 4.6, d2 = 9.2, h = 2.3, $fn = 32); }
    }
}

size = reach + wall + foot;
for (i = [0, 1], j = [0, 1]) translate([i * (size + 4), j * (size + 4), 0]) stop();
