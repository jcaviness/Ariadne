# Roadmap

The goal: the owner asks Gemini for a part, Gemini picks the filament and sends the job, and the finished part lies in the basket. No taps, no hands near the printer, and no AI inside Ariadne. The owner only reloads plates and filament and empties the basket.

Each line has an issue with what is known, what is left and when it is done. Take them from the top. Anything that moves or heats the printer needs the owner's own word for that try.

## Now: before it may print by itself

1. Done on December 31: the camera knows where a swap leaves the bed (#17) and what the front looks like with and without a stuck plate (#24), with both proofs passed
2. Done once on December 31, and once more is needed: a good print with the warm swap at its end. The swap ran by itself; the look at the front afterwards took the lit screen for a stuck plate and stopped. That is taught, and not yet seen in a swap: #13, #24
3. See the check for failed prints catch real loose strands while they happen (#11), and that print being dumped (#14)
4. Teach the empty corner and try finding a lost position: #15
5. Find out whether Stop halts moves that are sent directly: #16

Live printing stays off until 1 to 3 are done.

Then a real set of two plates from start to end, `parts/toy-boat-whale`: #25

## Next: the owner out of the loop

- Drive connected, and a first job sent and followed up by Gemini: #19
- The plate check in daylight, with every spare plate, and with a hand in view: #18
- Only one copy of Ariadne reporting to Home Assistant: #20

## Later

- Parts that come loose in one piece, and poor surfaces: #21
- Why the printer ignores a file with only a swap, if that ever matters: #12

## Built

Checking and slicing jobs, the check for parts on too small a foot, the plate check with its proof, the printer's light, filament and slots in `STATUS.txt`, watching a print in close-ups without a gap and pausing it, the swap at the end of each print while the plate is warm, looking whether the old plate is gone and pushing it off once, dumping failed prints, finding a lost position, Home Assistant status and phone alerts, the slot picked by type, color and what is left, another slot when one runs out, sets of plates with one more try for a failed one, and a word when more plates are needed than loaded. Issues #2 to #9 are about the first version, which pull request #10 replaces; close them once it is merged.

## Not wanted

- A pause button on the board, or any other step for the owner before a print.
- Outside AI, paid services or accounts for watching prints.
- Clearing the bed by hand as the normal way.
- Waiting for the bed to cool before a swap.
