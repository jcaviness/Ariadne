// Articulated toy set, 2 of 2: chunky print-in-place articulated whale (~158 x 62 x 26 mm).
// Toddler-safe (every segment >= 32 mm, captive hinges that cannot pop apart, pressed-in features).
// Original parametric design. Flat belly on Z=0, prints without supports.
$fn = 48;

// Captive print-in-place horizontal-bar hinge (zero supports, flat on Z=0, cannot pop apart).
// Joint origin is at x = 0, y = 0: Segment A ends at x <= -seg_gap/2, Segment B starts at x >= +seg_gap/2.
clearance = 0.35; // A1 Mini print-in-place clearance at 0.2 mm layers (0.3-0.4 mm recommended)
seg_gap   = 2.0;
loop_w    = 9.0;
loop_t    = 4.6;
bar_x     = 5.0;
bar_z     = 5.4;
xy_clr    = max(clearance * 2.5, 0.8);
z_clr     = max(clearance * 2.5, 0.8);
pocket_w  = loop_w + 2 * xy_clr;
bar_z0    = loop_t + z_clr;
top_z0    = bar_z0 + bar_z + z_clr;
bar_x1    = -seg_gap / 2 - xy_clr;
bar_x0    = bar_x1 - bar_x;
post_x1   = bar_x0 - xy_clr;
post_x0   = post_x1 - loop_t;
pocket_x0 = post_x0 - xy_clr;

module hinge_pocket(H = 26) {
    translate([pocket_x0, -pocket_w / 2, -0.2])
        cube([0.6 - pocket_x0, pocket_w, H + 0.4]);
}

module hinge_bar() {
    translate([bar_x0, -(pocket_w / 2 + 2.5), bar_z0])
        cube([bar_x, pocket_w + 5.0, bar_z]);
}

module hinge_loop() {
    // Bottom bar flat on Z=0, front post inside pocket, top bar bridging back to Segment B.
    translate([post_x0, -loop_w / 2, 0])
        cube([seg_gap / 2 + 3.5 - post_x0, loop_w, loop_t]);
    translate([post_x0, -loop_w / 2, 0])
        cube([loop_t, loop_w, top_z0 + loop_t]);
    translate([post_x0, -loop_w / 2, top_z0])
        cube([seg_gap / 2 + 3.5 - post_x0, loop_w, loop_t]);
}


module flat_dome(x0, x1, w0, w1, h0, h1) {
    r0 = min(w0 / 2, 9);
    r1 = min(w1 / 2, 9);
    hull() {
        for (sy = [-1, 1]) {
            translate([x0 + r0, sy * (w0 / 2 - r0), 0]) cylinder(r = r0, h = max(2, h0 - 6));
            translate([x0 + r0, sy * (w0 / 2 - r0), max(2, h0 - 6)]) scale([1, 1, 6 / r0]) sphere(r = r0);
            translate([x1 - r1, sy * (w1 / 2 - r1), 0]) cylinder(r = r1, h = max(2, h1 - 6));
            translate([x1 - r1, sy * (w1 / 2 - r1), max(2, h1 - 6)]) scale([1, 1, 6 / r1]) sphere(r = r1);
        }
    }
}

// Segments:
// Head: [-78, -28] (w 42->44, h 24->26) + wide flat side fins
// Mid1: [-26, 6]   (w 42->38, h 25->23)
// Mid2: [8, 40]    (w 36->32, h 22->20)
// Tail: [42, 78]   (body 32->22 + wide chunky rounded flukes 50 mm wide, flat on Z=0)
// Joints at x = -27, +7, +41

// 1. Whale Head
difference() {
    union() {
        flat_dome(-78, -28, 38, 44, 24, 26);
        // Sturdy wide flat side fins on Z=0
        for (sy = [-1, 1])
            hull() {
                translate([-44, sy * 17, 0]) cylinder(d = 16, h = 7);
                translate([-36, sy * 27, 0]) cylinder(d = 12, h = 6);
            }
    }
    translate([-27, 0, 0]) hinge_pocket(28);
    // Recessed eyes
    for (sy = [-1, 1])
        translate([-64, sy * 19.5, 13]) sphere(d = 6.5);
    // Recessed blowhole
    translate([-52, 0, 23]) cylinder(d1 = 5, d2 = 7.5, h = 5);
    // Recessed smile
    translate([-76, 0, 8]) rotate([0, 90, 0])
        difference() {
            cylinder(d = 16, h = 6, center = true);
            cylinder(d = 12, h = 7, center = true);
            translate([-9, -10, -4]) cube([9, 20, 8]);
        }
}
translate([-27, 0, 0]) hinge_bar();

// 2. Body segment 1
union() {
    difference() {
        flat_dome(-26, 6, 42, 38, 25, 23);
        translate([7, 0, 0]) hinge_pocket(26);
    }
    translate([7, 0, 0]) hinge_bar();
    translate([-27, 0, 0]) hinge_loop();
}

// 3. Body segment 2
union() {
    difference() {
        flat_dome(8, 40, 36, 33, 22, 20);
        translate([41, 0, 0]) hinge_pocket(24);
    }
    translate([41, 0, 0]) hinge_bar();
    translate([7, 0, 0]) hinge_loop();
}

// 4. Articulated chunky tail fluke segment
union() {
    flat_dome(42, 68, 32, 26, 20, 14);
    // Wide chunky rounded tail flukes, flat on Z=0
    for (sy = [-1, 1])
        hull() {
            translate([58, sy * 6, 0]) cylinder(d = 16, h = 11);
            translate([72, sy * 19, 0]) cylinder(d = 14, h = 9);
        }
    translate([41, 0, 0]) hinge_loop();
}
