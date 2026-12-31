// Drop rails, RIGHT rail. A pair of slides between the plate changer's front ramp and the edge of the bench, so that an old plate
// that leaves the ramp goes on sliding into the basket and cannot come to rest on the bench or on its edge.
//
// MEASURE FIRST, in millimetres, with the printer idle. Nothing is made until both are filled in.
ramp_height = 0;   // from the bench up to the lowest point of the ramp's front edge
to_edge     = 0;   // from the ramp's front edge, straight forward, to the edge of the bench

under  = 4;    // the rail starts this much lower than the ramp, so a plate always steps down
gap    = 4;    // space between the ramp and the rail
over   = 25;   // how far the rail reaches past the edge of the bench
wide   = 36;   // of the slide
wall   = 4;    // the outer wall that keeps the plate in line
guide  = 14;   // how much the wall stands above the slide
steep  = 25;   // degrees; less than this and a plate may stop on it
nose   = 6;    // thickness at the far end

high  = ramp_height - under;
foot  = to_edge - gap;          // the part that stands on the bench
long  = foot + over;
angle = atan((high - nose) / long);

assert(ramp_height > 0 && to_edge > 0, "measure ramp_height and to_edge first, and fill them in");
assert(long <= 175 && high + guide <= 175, "too large for the plate of the A1 mini");
assert(foot >= 30, "too close to the edge of the bench to stand; a plate drops clear of it without rails");
assert(angle >= steep, str("only ", round(angle), " degrees steep: move the printer closer to the edge of the bench"));

// Lies on its outer wall for printing.
module rail() {
    linear_extrude(wall) polygon([[0, 0], [foot, 0], [long, 0], [long, nose + guide], [0, high + guide]]);
    linear_extrude(wall + wide) difference() {
        polygon([[0, 0], [long, 0], [long, nose], [0, high]]);
        // Hollow, with a floor to tape or screw to the bench.
        offset(r = -4) polygon([[0, 0], [foot, 0], [foot, nose + (high - nose) * over / long], [0, high]]);
    }
}
mirror([1, 0, 0]) rail();
