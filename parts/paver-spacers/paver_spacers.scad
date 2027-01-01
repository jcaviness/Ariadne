// Paver spacers, 12 alike, to pull out and use again. One end is the narrow gap, the other the widest one that still counts as good.
// On a curve the narrow end goes at the inside edge; if the wide end drops in loose at the outside edge, that paver needs a cut. Millimetres.
narrow = 3;      // 1/8 inch
widest = 4.8;    // 3/16 inch, the most the paver makers' guide allows (1/16 to 3/16)
blade  = 32;     // how deep it goes between the pavers
grip   = 30;     // rests on top of the two pavers
bar    = 6;
thick  = 14;
count  = [6, 2];

module spacer() linear_extrude(thick) {
    offset(r = 2, $fn = 24) offset(delta = -2) translate([-grip / 2, -bar / 2]) square([grip, bar]);
    for (s = [[1, narrow], [-1, widest]]) polygon([[-s[1] / 2, 0], [s[1] / 2, 0], [s[1] / 2, s[0] * (bar / 2 + blade - 4)], [s[1] / 4, s[0] * (bar / 2 + blade)], [-s[1] / 4, s[0] * (bar / 2 + blade)], [-s[1] / 2, s[0] * (bar / 2 + blade - 4)]]);
}

// Neighbours are shifted by half a length, so that the blades of one lie beside the bar of the next.
for (i = [0 : count[0] - 1], j = [0 : count[1] - 1]) translate([i * 20, j * (bar + 2 * blade + 4) + (i % 2) * (bar / 2 + blade / 2 + 2), 0]) spacer();
