# Roadmap

The goal: the owner asks Gemini for a part, Gemini picks the filament and sends the job, and the finished part lies in the basket. No taps, no hands near the printer, and no AI inside Ariadne. The owner only reloads plates and filament and empties the basket.

Each line has an issue with what is known, what is left and when it is done. Take them from the top. Anything that moves or heats the printer needs the owner's own word for that try.

## Now: before it may print by itself

1. The check for failed prints has to see real loose strands through this camera: #11
2. Teach the plate check where a swap leaves the bed: #17
3. Watch one good print with the swap at its end: #13
4. Watch a failed print being dumped: #14
5. Teach the empty corner and try finding a lost position: #15
6. Find out whether Stop halts moves that are sent directly: #16

Live printing stays off until 1 to 4 are done.

## Next: the owner out of the loop

- Drive connected, and a first job sent and followed up by Gemini: #19
- The plate check in daylight, with every spare plate, and with a hand in view: #18
- Only one copy of Ariadne reporting to Home Assistant: #20

## Later

- Parts that come loose in one piece, and poor surfaces: #21
- A word before plates or filament run out: #22
- Why the printer ignores a file with only a swap, if that ever matters: #12

## Built

Checking and slicing jobs, the check for parts on too small a foot, the plate check with its proof, the printer's light, filament and slots in `STATUS.txt`, watching a print and pausing it, the swap at the end of each print, dumping failed prints, finding a lost position, Home Assistant status and phone alerts. Issues #2 to #9 are about the first version, which pull request #10 replaces; close them once it is merged.

## Not wanted

- A pause button on the board, or any other step for the owner before a print.
- Outside AI, paid services or accounts for watching prints.
- Clearing the bed by hand as the normal way.
