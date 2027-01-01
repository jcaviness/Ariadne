// Hose guides: a smooth bollard on a spike, for the corner of a bed, so that a dragged hose slides round it and not over the plants. Two on a plate.
// The spike is printed lying down, so that its layers run along it and it does not snap. In hard ground a 1/2 inch rebar fits the same hole.
// PETG: PLA goes soft in summer sun. Millimetres.
foot  = 62;
waist = 36;
rim   = 52;
high  = 56;
hole  = 15;     // square
play  = 0.4;    // on each side of the spike
spike = 168;

module bollard() difference() {
    rotate_extrude($fn = 96) difference() {
        polygon([[0, 0], [foot / 2, 0], [foot / 2, 4], [waist / 2, 17], [waist / 2, 38], [rim / 2, 47], [rim / 2, high - 2], [rim / 2 - 2, high], [0, high]]);
    }
    translate([-hole / 2, -hole / 2, -1]) cube([hole, hole, high + 2]);
    // the head of the spike sits flush in the top
    translate([0, 0, high - 7]) linear_extrude(8) square(hole + 9, center = true);
}

// Head at the left, point at the right, flat side down.
module spike() {
    w = hole - 2 * play; head = hole + 8;
    linear_extrude(w) polygon([[0, (head - w) / 2], [0, head], [6, head], [6, head / 2 + w / 2], [spike - 45, head / 2 + w / 2], [spike, head / 2 + 2], [spike, head / 2 - 2], [spike - 45, head / 2 - w / 2], [6, head / 2 - w / 2], [6, 0], [0, 0]]);
}

for (i = [0, 1]) { translate([foot / 2 + i * (foot + 5), foot / 2, 0]) bollard(); translate([0, foot + 5 + i * (hole + 12), 0]) spike(); }
