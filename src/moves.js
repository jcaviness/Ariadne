// Moves sent straight to an idle printer, in steps. The printer runs these where it ignores a file that holds only a swap, but it reports
// nothing back about them. So every step is given the time it takes, and the next one goes out only after a look at the printer.
// needs: the axes whose position must be known before a step (bits of home_flag). look: the camera has to see an empty corner first.
const X = 1, Y = 2, Z = 4, REACH = { X: 200, Y: 190, Z: 190 }, FASTEST = { X: 200, Y: 200, Z: 20 };

// Finds the position again with a part still on the plate, and without heat. The printer's own way touches down in the middle, on the
// part. This lifts the head off whatever it stands on, finds X and Y at the ends of their rails, and touches down in the back left corner.
// Where FIND touches down with G28 Z P0 T300, and the safety margin around the nozzle + toolhead shroud (mm).
export const FIND_POINT = { x: 25, y: 175 };
export const FIND_MARGIN = 15;

// Whether a sliced print's extruded XY footprint plus margin clearly misses the FIND touch-down corner.
export function cornerClear(bounds, point = FIND_POINT, margin = FIND_MARGIN) {
  if (!bounds || !['minX', 'maxX', 'minY', 'maxY'].every((k) => Number.isFinite(bounds[k]))) return false;
  return point.x < bounds.minX - margin || point.x > bounds.maxX + margin
    || point.y < bounds.minY - margin || point.y > bounds.maxY + margin;
}

export const FIND = [
  { gcode: 'M17\nG91\nG380 S2 Z30 F1200\nG380 S3 Z-20 F1200\nG1 Z5 F1200\nG90\nG28 X\nM400\n', ms: 28000 },
  { gcode: 'G90\nG1 X25 Y175 F3000\nM400\n', ms: 9000, needs: X | Y },
  { gcode: 'G28 Z P0 T300\nG1 Z5 F600\nM400\n', ms: 40000, needs: X | Y, look: true },
  { gcode: 'G90\nG1 Z180 F600\nM400\n', ms: 22000, needs: X | Y | Z },
];

// For an old plate that came to rest on the front of the printer instead of dropping off. The bed pushes it on slowly, as far as it goes,
// then backs up a little, which made it tip off the one time this was tried. Last, the bed goes back to where the swap left it, so that the
// camera sees what it was taught. home: that place.
export const pushSteps = (home) => [
  { gcode: 'G90\nG1 Y180 F300\nG1 Y186.5 F200\nM400\n', ms: 60000, needs: X | Y | Z },
  { gcode: 'G90\nG1 Y171.5 F300\nM400\n', ms: 10000, needs: X | Y | Z },
  { gcode: `G90\nG1 Y${home} F900\nM400\n`, ms: 20000, needs: X | Y | Z },
];

// The approved swap in short pieces of at most 12 lines each, about the most that has been seen to work. Each piece says again how to
// read its numbers and how fast to go, and lasts as long as its moves take, with room to spare.
export function swapSteps(text, size = 9) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/;.*/, '').trim()).filter(Boolean), steps = [], at = {};
  let mode = 'G90', feed = 0;
  for (let i = 0; i < lines.length; i += size) {
    const part = lines.slice(i, i + size), head = [mode, ...(feed ? [`G1 F${feed}`] : [])];
    let s = 0;
    for (const l of part) {
      if (/^G9[01]\b/.test(l)) mode = l.slice(0, 3);
      const wait = /^G0*4\s+([PS])([\d.]+)/.exec(l);
      if (wait) s += wait[1] === 'P' ? wait[2] / 1000 : +wait[2];
      if (!/^G0*[01]\s/.test(l)) continue;
      feed = +(/F([\d.]+)/.exec(l)?.[1] || feed);
      s += Math.max(0, ...[...l.matchAll(/([XYZ])(-?[\d.]+)/g)].map(([, a, v]) => {
        const far = mode === 'G91' ? Math.abs(v) : at[a] === undefined ? REACH[a] : Math.abs(v - at[a]);
        if (mode === 'G90') at[a] = +v; else if (at[a] !== undefined) at[a] += +v;
        return far / Math.min(FASTEST[a], (feed || 600) / 60);
      }));
    }
    steps.push({ gcode: `${[...head, ...part, 'M400'].join('\n')}\n`, ms: Math.round((s * 1.2 + 4) * 1000), needs: X | Y | Z, swap: true });
  }
  return steps;
}
