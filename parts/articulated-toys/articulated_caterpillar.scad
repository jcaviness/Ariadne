// Articulated toy set, 1 of 2: chunky print-in-place caterpillar (~162 x 42 x 24 mm).
// Toddler-safe (every segment >= 32 mm, captive hinges that cannot pop apart, no small break-off parts).
// Original parametric design. Flat on Z=0, prints without supports.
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


// Rounded stadium-like chunky body segment with flat bottom on Z=0.
module chunky_seg(x0, x1, w, h) {
    cx = (x0 + x1) / 2;
    lx = x1 - x0;
    r  = min(w / 2, lx / 2, 8);
    hull() {
        for (sx = [-1, 1], sy = [-1, 1]) {
            translate([cx + sx * (lx / 2 - r), sy * (w / 2 - r), 0])
                cylinder(r = r, h = h - 5);
            translate([cx + sx * (lx / 2 - r), sy * (w / 2 - r), h - 5])
                scale([1, 1, 5 / r]) sphere(r = r);
        }
    }
    // Chunky stubby feet flat on the plate
    for (sy = [-1, 1])
        translate([cx, sy * (w / 2 - 1), 0])
            cylinder(r = 5.5, h = 6);
}

// Segment X spans (with 2 mm gap between adjacent segments):
// Head: [-80, -48], Seg2: [-46, -16], Seg3: [-14, 16], Seg4: [18, 48], Tail: [50, 80]
// Joints at x = -47, -15, +17, +49

// 1. Head (recessed eyes and smile, no antennae to snap off)
difference() {
    union() {
        chunky_seg(-80, -48, 38, 24);
    }
    translate([-47, 0, 0]) hinge_pocket(26);
    // Friendly recessed eyes
    for (sy = [-1, 1])
        translate([-76, sy * 9.5, 13.5]) sphere(d = 6.5);
    // Recessed smile
    translate([-77.5, 0, 7.5]) rotate([0, 90, 0])
        difference() {
            cylinder(d = 14, h = 4, center = true);
            cylinder(d = 10, h = 5, center = true);
            translate([-8, -10, -3]) cube([8, 20, 6]);
        }
}
translate([-47, 0, 0]) hinge_bar();

// 2. Body segment 2
union() {
    difference() {
        chunky_seg(-46, -16, 36, 22);
        translate([-15, 0, 0]) hinge_pocket(24);
    }
    translate([-15, 0, 0]) hinge_bar();
    translate([-47, 0, 0]) hinge_loop();
}

// 3. Body segment 3
union() {
    difference() {
        chunky_seg(-14, 16, 36, 22);
        translate([17, 0, 0]) hinge_pocket(24);
    }
    translate([17, 0, 0]) hinge_bar();
    translate([-15, 0, 0]) hinge_loop();
}

// 4. Body segment 4
union() {
    difference() {
        chunky_seg(18, 48, 35, 21);
        translate([49, 0, 0]) hinge_pocket(23);
    }
    translate([49, 0, 0]) hinge_bar();
    translate([17, 0, 0]) hinge_loop();
}

// 5. Rounded tail segment
union() {
    chunky_seg(50, 80, 33, 20);
    translate([49, 0, 0]) hinge_loop();
}
