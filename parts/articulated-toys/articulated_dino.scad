// Articulated toy (standalone): chunky print-in-place flexi dinosaur (~166 x 62 x 22 mm).
// Lies flat on its side on Z=0 (classic flexi-dino style), zero supports, toddler-safe (>= 32 mm segments, rounded bumps).
// Original parametric design.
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


DINO_H = 22;

module pill2d(p1, r1, p2, r2) {
    hull() {
        translate(p1) circle(r = r1);
        translate(p2) circle(r = r2);
    }
}

module xclip(x0, x1) {
    intersection() {
        children();
        translate([x0, -60]) square([x1 - x0, 120]);
    }
}

// Joints along y = 0 at x = -34, +4, +42 (2 mm gap between segments)
// 1. Head + curved neck segment (x in [-84, -35])
difference() {
    linear_extrude(height = DINO_H) xclip(-84, -35) {
        // Neck base extending cleanly to x = -35
        pill2d([-52, 0], 15, [-35, 0], 15);
        // Thick curved neck rising in +Y
        pill2d([-50, 2], 14, [-62, 24], 12);
        // Friendly chunky rounded dino head & snout
        pill2d([-62, 24], 13, [-73, 21], 10);
    }
    translate([-34, 0, 0]) hinge_pocket(DINO_H + 2);
    // Recessed eyes on both sides (top and bottom faces)
    translate([-64, 26, DINO_H - 1.5]) cylinder(d = 6, h = 3);
    translate([-64, 26, -0.5]) cylinder(d = 6, h = 3);
}
translate([-34, 0, 0]) hinge_bar();

// 2. Front body + chunky front leg (x in [-33, +3])
union() {
    difference() {
        linear_extrude(height = DINO_H) xclip(-33, 3) {
            pill2d([-33, 1], 16, [3, 3], 17);
            // Chunky rounded front leg extending in -Y
            pill2d([-15, -6], 11, [-15, -22], 9);
            // Soft rounded back bump (+Y, no sharp spikes)
            translate([-15, 22]) circle(r = 7.5);
        }
        translate([4, 0, 0]) hinge_pocket(DINO_H + 2);
    }
    translate([4, 0, 0]) hinge_bar();
    translate([-34, 0, 0]) hinge_loop();
}

// 3. Back body + chunky hind leg (x in [+5, +41])
union() {
    difference() {
        linear_extrude(height = DINO_H) xclip(5, 41) {
            pill2d([5, 3], 17, [41, 0], 15);
            // Chunky rounded hind leg extending in -Y
            pill2d([23, -6], 11, [23, -22], 9);
            // Soft rounded back bump (+Y)
            translate([23, 22]) circle(r = 7.5);
        }
        translate([42, 0, 0]) hinge_pocket(DINO_H + 2);
    }
    translate([42, 0, 0]) hinge_bar();
    translate([4, 0, 0]) hinge_loop();
}

// 4. Chunky rounded tail segment (x in [+43, +82])
union() {
    linear_extrude(height = DINO_H) xclip(43, 84) {
        pill2d([43, 0], 15, [72, -3], 10);
        // Soft rounded tail-top bump
        translate([56, 15]) circle(r = 6);
    }
    translate([42, 0, 0]) hinge_loop();
}
