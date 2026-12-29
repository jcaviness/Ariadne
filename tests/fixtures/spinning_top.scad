// Simple watertight, Z-grounded test spinning top toy for Project Ariadne (PRT-20261228-001)
// Dimensions: ~40mm diameter x 34mm height (well within A1 Mini 180x180x180mm bed)
$fn = 64;


module spinning_top() {
    // Tapered body starting flat on the build plate (Z=0)
    // Broad flat base ring (2mm tall tip truncation for easy bed adhesion without supports)
    cylinder(h = 4, d1 = 4, d2 = 12);
    translate([0, 0, 4])
        cylinder(h = 10, d1 = 12, d2 = 40);
    // Upper bevel
    translate([0, 0, 14])
        cylinder(h = 4, d1 = 40, d2 = 14);
    // Finger stem
    translate([0, 0, 18])
        cylinder(h = 14, d1 = 8, d2 = 7);
    // Rounded knob cap
    translate([0, 0, 32])
        cylinder(h = 2, d1 = 9, d2 = 6);
}


spinning_top();