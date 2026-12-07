# Standing

**Standing** is a number from 0 to 100 that every person in **People** carries, and the history that
explains it. It starts at 100 for everyone and moves only on what you accept: a signal you confirmed, or
an adjustment you made by hand. It wears off over time. It is for administrators only. It is never a
verdict and Wardarr takes no action because of it: nothing is stopped, sent or changed.

## Where you see it

- **People:** a person with something counting against them has a small badge ("Standing 75, Fair").
  People at 100 have no badge, and neither does anyone whose movements cancel out. The sentence at the top
  says how many have one. For a merged person the badge is the lowest of their histories (hover it).
- **A person's page:** a Standing section with the number, a sentence, a chart over time and the history of
  every movement, newest first. Each entry says what it was, who decided and when, your note, and how much
  of it is left.
- **A signal:** under "What was decided", the evidence says what confirming it would take off before you
  press the button, and what it counts now once you have.

## What moves it

| You do                                      | Standing                                                      |
| ------------------------------------------- | ------------------------------------------------------------- |
| Confirm a signal                            | Goes down by the weight of its kind                           |
| Acknowledge, mark as expected, or reopen it | Nothing. If you had confirmed it, that movement is taken back |
| Adjust by hand                              | Goes down or up by the points you give, with a note you write |

Only what you confirm lowers standing. A signal that has merely been raised does not. "Acknowledged" means
"seen", not "true", so it never weighs. "Expected" never weighs, and marking a confirmed signal as expected
gives its points back.

**Adjust by hand** is for what no signal shows. Choose lower or raise, the points (1 to 50) and write what
happened and why (at least 3 characters). It stays in the history and can be taken back, which keeps the
line and marks it as taken back. A movement that comes from a signal is taken back by changing the signal's
decision.

## How it wears off

A movement counts in full for 30 days after the incident, then gives its points back evenly over 150 days,
and then it no longer counts. Nothing runs for this to happen; standing is worked out from the clock. The
page says on which day standing is clean again if nothing else is added.

Standing is 100 minus what the movements count now. It is never below 0 and never above 100. A credit
(a raise by hand) fades exactly like a debit does. If a credit runs out before the debit it covered,
standing can touch 100 and fall again; the date shown is the day it is clean for good.

- **Clean** is exactly 100: nothing you accepted counts. It does not mean the person is trustworthy; it
  means nothing is recorded.
- **Good** is 80 to 99, **Fair** 50 to 79, **Low** 0 to 49. They are names for stretches of the number.

## The weights

In **People → Signals → Detections**, the Standing card lists how many points each kind of signal takes
off when you confirm it, and how long a movement counts in full, how long it takes to fade, and how long
the history is kept after a movement stops counting. A sentence under the weights gives an example of what the numbers mean. "Back to defaults" puts the
standard values back in the form (nothing is saved until you press Save), and values that are extreme (a
weight of 40 or more, no full-weight period, a fade under a week) are asked about before they are saved.
There is a link to the card from a person's Standing section.

| Kind                   | Points |
| ---------------------- | ------ |
| Impossible travel      | 20     |
| Two places at once     | 15     |
| Countries and networks | 15     |
| Many streams at once   | 10     |
| Many new devices       | 10     |
| Unused accounts        | 0      |

A kind at 0 is still recorded in the history; it moves nothing. Saved settings apply to what you confirm
from then on; movements already made keep the terms they were made under.

## The chart

The chart shows standing over time, with a mark for every cause: a diamond for a signal you confirmed, a
second shape for an adjustment by hand, a ring where one was taken back. The dashed line ahead is where
standing goes if nothing else is added. Its caption states what moved it, in a sentence. Tab to the
chart, then use the left and right arrow keys to move between the marks (Home and End jump to the first and
last); the readout under it says what each one was. The same data is available to a screen reader as a table.

The past in the chart is what you knew then: a movement counts from the day you decided it.

## Merged and forgotten people

When two accounts are merged into one person, each keeps its own history and the person's standing is the
lowest of them, never the sum. The page names them ("Jonas 90, jonas 80"). Taking a merge out gives back the
histories that came with that person. When accounts were merged one after another, take the merges out
last first: the first undo returns the last person with everyone who had been merged into them, the
next returns the next. Forgetting a person deletes their standing history with them.

## Keeping and removing

A movement is kept for 365 days (change it in the Standing card) after it stops counting or is taken back,
then deleted. A person keeps at most 300 movements.
