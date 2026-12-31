// Toy set, 1 of 2: a chunky harbor boat, 72 x 34 x 34 mm. Original design. Stands on its whole flat hull, prints without supports.
// One piece and no thin parts, so that nothing breaks off in small hands.
long = 72;
wide = 34;
hull = 15;
$fn  = 64;

module outline(inset = 0) offset(r = -inset) hull() {
    translate([wide / 2, wide / 2]) circle(d = wide - 2);          // round stern
    translate([long - 26, wide / 2]) circle(d = wide);             // widest here
    translate([long - 3, wide / 2]) circle(d = 6);                 // blunt bow
}

difference() {
    union() {
        // The foot is a little smaller, which hides a brim edge and still leaves nearly the whole outline on the plate.
        hull() { linear_extrude(0.4) outline(1.2); translate([0, 0, 1.6]) linear_extrude(hull - 1.6) outline(); }
        translate([12, 7, 5]) cube([22, 20, 22]);                  // cabin
        hull() { translate([12, 7, 26.9]) cube([22, 20, 0.1]); translate([14, 9, 28.5]) cube([18, 16, 0.5]); }
        translate([23, wide / 2, 28]) cylinder(d = 11, h = 6);     // funnel
    }
    // Open deck around the cabin, with a solid floor below it.
    difference() { translate([0, 0, 9]) linear_extrude(hull) outline(3); translate([12, 7, 0]) cube([22, 20, 40]); }
    // Round windows on both sides, and a front window. Small enough to print without supports.
    for (x = [18, 28]) translate([x, -1, 20]) rotate([-90, 0, 0]) cylinder(d = 6, h = 10);
    for (x = [18, 28]) translate([x, 25, 20]) rotate([-90, 0, 0]) cylinder(d = 6, h = 10);
    translate([32, wide / 2, 20]) rotate([0, 90, 0]) cylinder(d = 8, h = 10);
    translate([23, wide / 2, 31]) cylinder(d = 6, h = 4);
}
