// Drawer labels 1A to 6A and 1B to 5B. Flat back for double-sided tape. Raised letters: a paint marker drawn over the tops makes them stand out.
// The letters are drawn here rather than with a font, so that they come out the same on every computer. Millimetres.
wide  = 54;
high  = 22;
base  = 2;
raise = 1;
line  = 3;     // thickness of a stroke
gap   = 3;     // between labels on the plate
rows  = [["A", [1, 2, 3, 4, 5, 6]], ["B", [1, 2, 3, 4, 5]]];

// Strokes on a field 8 wide and 13 high.
function glyph(c) =
    c == 1 ? [[[1.5, 10.5], [4, 13], [4, 0]], [[1.5, 0], [6.5, 0]]] :
    c == 2 ? [[[0, 10.5], [1.2, 12.3], [3, 13], [5, 13], [7, 12.2], [8, 10.3], [7.6, 8], [0, 0], [8, 0]]] :
    c == 3 ? [[[0, 13], [8, 13], [4, 8], [6.4, 7.4], [8, 5.6], [8, 3], [6.6, 0.8], [4, 0], [1.6, 0.5], [0, 2.2]]] :
    c == 4 ? [[[6, 0], [6, 13], [0, 4], [8.5, 4]]] :
    c == 5 ? [[[7.5, 13], [0.8, 13], [0.4, 7.2], [3.6, 8], [6.4, 7.3], [8, 5.2], [8, 3], [6.5, 0.8], [3.8, 0], [1.5, 0.4], [0, 1.8]]] :
    c == 6 ? [[[7, 12.4], [4.6, 13], [1.8, 11.2], [0, 7], [0, 3.6], [1.3, 1], [4, 0], [6.6, 0.9], [8, 3.6], [6.8, 6.4], [4.2, 7.6], [1.4, 6.4], [0, 4.2]]] :
    c == "A" ? [[[0, 0], [4, 13], [8, 0]], [[1.4, 4.2], [6.6, 4.2]]] :
    [[[0, 0], [0, 13], [4.6, 13], [6.9, 12], [7.2, 9.6], [6.6, 7.6], [4.6, 6.8], [0, 6.8]], [[4.6, 6.8], [7.2, 5.8], [8, 3.6], [7.2, 1], [4.8, 0], [0, 0]]];

module draw(c) for (s = glyph(c)) for (i = [0 : len(s) - 2]) hull() for (p = [s[i], s[i + 1]]) translate(p) circle(d = line, $fn = 20);

module label(n, c) {
    linear_extrude(base) offset(r = 3, $fn = 32) offset(delta = -3) square([wide, high]);
    translate([0, 0, base - 0.01]) linear_extrude(raise + 0.01) { translate([wide / 2 - 13, 4.5]) draw(n); translate([wide / 2 + 5, 4.5]) draw(c); }
}

all = [for (r = rows) for (n = r[1]) [n, r[0]]];
for (i = [0 : len(all) - 1]) translate([(i % 3) * (wide + gap), floor(i / 3) * (high + gap), 0]) label(all[i][0], all[i][1]);
