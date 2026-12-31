// Toy set, 2 of 2: a round little whale, about 78 x 42 x 24 mm. Original design. Lies on its whole flat belly, prints without supports.
$fn = 72;

difference() {
    union() {
        // Body: the upper half of an egg, cut flat at the belly.
        intersection() {
            translate([26, 0, 2]) scale([26, 19, 22]) sphere(1);
            translate([-5, -30, 0]) cube([80, 60, 40]);
        }
        // Tail: gets lower and narrower toward the back, and ends in two flukes that lie on the plate.
        hull() { translate([40, 0, 0]) cylinder(d1 = 26, d2 = 14, h = 15); translate([62, 0, 0]) cylinder(d1 = 10, d2 = 7, h = 7); }
        for (s = [-1, 1]) hull() { translate([62, 0, 0]) cylinder(d1 = 10, d2 = 7, h = 7); translate([72, s * 14, 0]) cylinder(d1 = 11, d2 = 9, h = 5); }
        // Side fins, flat on the plate.
        for (s = [-1, 1]) hull() { translate([22, s * 14, 0]) cylinder(d1 = 12, d2 = 10, h = 4); translate([32, s * 21, 0]) cylinder(d1 = 7, d2 = 5, h = 4); }
    }
    // Eyes, a smile and a blowhole, all pressed in, so there is nothing to break off.
    for (s = [-1, 1]) translate([9, s * 12.3, 11]) sphere(d = 5);
    translate([26, 0, 6.2]) difference() { scale([27, 20.5, 1]) cylinder(r = 1, h = 1.4); scale([25, 18, 1]) translate([0, 0, -1]) cylinder(r = 0.985, h = 4); translate([-14, -30, -1]) cube([60, 60, 5]); }
    translate([24, 0, 21]) cylinder(d1 = 4, d2 = 6, h = 5);
}
