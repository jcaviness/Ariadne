// Downspout adapter: a 2 x 3 inch downspout drops into the top, and the round end drops into a 4 inch drain pipe, so every joint sheds water downhill.
// PETG: PLA goes soft in summer sun. Millimetres.
spout_wide = 82.6;   // 3 1/4 inch: the larger of the sizes sold as "2 x 3"
spout_deep = 60.3;   // 2 3/8 inch
play       = 1.5;    // on each side
pipe       = 98;     // outside of the round end; the inside of a 4 inch drain pipe, smooth or ribbed, is 100 or more
wall       = 2.6;
socket     = 42;     // how deep the downspout goes in
slope      = 48;
spigot     = 42;     // how far the round end goes into the pipe
$fn = 96;

module box(grow) { w = spout_wide + 2 * play + 2 * grow; d = spout_deep + 2 * play + 2 * grow; offset(r = 5 + grow) square([w - 10 - 2 * grow, d - 10 - 2 * grow], center = true); }
module at(z) translate([0, 0, z]) linear_extrude(0.02) children();

difference() {
    union() {
        cylinder(d = pipe, h = spigot);
        // a collar that rests on the rim of the pipe
        translate([0, 0, spigot - 10]) cylinder(d1 = pipe, d2 = pipe + 12, h = 7);
        translate([0, 0, spigot - 3]) cylinder(d = pipe + 12, h = 3);
        hull() { at(spigot) circle(d = pipe); at(spigot + slope) box(wall); }
        translate([0, 0, spigot + slope]) linear_extrude(socket) box(wall);
    }
    // thicker at the very end, which gives it a wide foot on the printer's plate
    translate([0, 0, -0.01]) cylinder(d = pipe - 9, h = 4.02);
    translate([0, 0, 4]) cylinder(d1 = pipe - 9, d2 = pipe - 2 * wall, h = 4);
    translate([0, 0, 7.99]) cylinder(d = pipe - 2 * wall, h = spigot - 7.98);
    // narrower than the downspout at the bottom of the socket: a ledge for it to stand on
    hull() { at(spigot) circle(d = pipe - 2 * wall); at(spigot + slope) box(-play - 2); }
    translate([0, 0, spigot + slope]) linear_extrude(socket + 1) box(0);
    // two holes for the short screws that hold a downspout
    for (s = [-1, 1]) translate([0, 0, spigot + slope + socket / 2]) rotate([90, 0, 0]) translate([0, 0, s * (spout_deep / 2 + play + wall / 2)]) cylinder(d = 3.6, h = 12, center = true, $fn = 24);
}
