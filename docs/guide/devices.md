# Devices

**People → Devices** lists every device your media servers have seen, which of them make a server
convert streams, why, and what would stop it. It is for administrators only (a device is often
named after a person) and appears with People once a media server is connected.

It answers one question first: which device is the one? The page opens with a sentence such as
"Guest room TV causes about 57 % of the conversion load, mostly HEVC HDR10 converted to H.264", a
chart of the heaviest devices, and then the list of every device. "Mostly" is said only when that
cause is more than half of the device's load; otherwise it says "most often".

## The words

- **Device**: one piece of hardware someone plays on (a television, a phone). It is not a **player**
  (an app on a platform), which is the unit of [Converted streams](converted-streams.md). Two
  devices running the same app are two devices here, and each is judged on its own plays. Wardarr
  tells devices apart by the id the media server gives them, and only where a server gives none by
  name and app (then two devices with the same name and app run together as one row). When names
  repeat, the page adds the person or app to tell them apart, and a number when even that is alike.
- **Conversion load**: how much work a device gives the server, in _weighted minutes a week_. It is
  not a measurement of processor use. Wardarr cannot see your server's processor or graphics card;
  the weights are a stated guess at relative effort, printed on the page.
- **Converted**: the server changed the picture or the sound for this device. Repackaging only
  (direct stream) costs the server little and is not counted.

## How the conversion load is counted

For each play the server converted, Wardarr takes the minutes it converted and multiplies them by
a weight for the play's leading reason. A device's load is that sum, per week of the days Wardarr has plays for in the time range (7, 30, 90
or 365 days). If Wardarr has recorded for 10 days and you look at 30, it divides by 10 days (never
less than a week), not by 30. That is the days of the install, the same for every device: a device
first seen only last week, in a 90-day range, is counted over the whole range and so looks lighter
than it is per week it was there.

| Leading reason                                | Weight      |
| --------------------------------------------- | ----------- |
| Subtitles burned in                           | × 1.5       |
| Video format, HDR format, same codec, unclear | × 1         |
| Audio format                                  | × 0.25      |
| Repackaging (direct stream)                   | not counted |

The reason is the one the media server gave. "Same codec, converted anyway" is shown as it is and
never given a remedy, because the data cannot tell a bit rate limit from a profile the player does
not take.

- **Not enough plays to judge.** A device needs 5 plays with a known delivery in the range. Below
  that it has no load at all, which is not the same as a load of zero, and it stays out of the
  chart. The list says so in words.
- **Delivery not reported.** Some servers do not say how a stream was delivered. Those plays are
  unknown, never counted as direct, and a device with only such plays says nothing about
  conversions.
- **Exact minutes and estimates.** Wardarr keeps the minute-by-minute record of a play for 14 days by
  default; the admin can set 1 to 90 days. For older plays the whole play counts, at most. When a
  quarter or more of the leading device's load rests on those plays, the page says "N % of this load
  rests on whole play times, because no minute record covers those plays (it reaches back D days)",
  and the list says "minutes estimated" on a device whose load is a quarter or more estimated. A play
  also counts as estimated when the server sent no usable per-minute data for it.
- **What is not counted.** Picture size and bit rate are not counted, and tone mapping can cost your
  server far more than a plain conversion, so the load can understate a device that is tone mapped.
- **A share** is the device's part of the load of every converted play, including plays whose
  device Wardarr does not know (the sentence under the chart says how many).
- **Too many converted plays.** Wardarr reads the newest 20,000 converted plays of the range. If a
  device is missing a tenth or more of its converted plays because of that, it is shown as not
  judged instead of with a confident zero, and the page says so next to the numbers: such a device
  could be the culprit. A few plays beyond the limit do not unjudge a device.

## The first screen

- **The finding.** "X causes N % of the conversion load" when one device carries at least 40 %. When
  none does, it says no single device stands out and names the biggest. If devices with too few
  plays hold some of the load, a line under it says how many and about how much. When they hold
  as much as the biggest device that can be judged, or 40 % or more, the headline itself says so
  and that one of them could be the culprit, instead of "no single device stands out". When
  nothing was converted, it says so, unless the delivery is known for fewer than half of the
  plays: then it says conversions are not ruled out. When no device has enough plays yet, it says
  that instead of picking one. When every device that holds the load lost older plays to the read
  limit, it says that the newest plays are spread over devices that lost older ones, so none is
  judged; it does not say that plays are too few. When the read limit cuts the list, the line
  under it also says how much of the load the cut devices hold.
- **The chart.** One row per device, longest bar first (up to eight). The bar is split by cause,
  each with its own pattern (subtitles solid, then stripes, dots, a cross-hatch, a checkerboard and
  horizontal lines for audio), also in the legend, so no cause depends on lightness alone.
  Under each name the causes are written out ("95 % video format, 5 % audio"; up to three, else
  two and "and N more"). The load is in weighted minutes a week: a stated guess at effort, not CPU use. Choose a row
  to open the device. Use the arrow keys
  to move between rows, Home and End to jump, Enter to open; the line under the chart says what the
  row you are on holds.
- **All devices.** The list shows each device with its people, its player, what it mostly plays
  (for example "HEVC · 4K · HDR10 · MKV"), how many of its plays converted, and when it last played.
  The filters show all, only the ones that converted, the new ones or the shared ones. The search
  box (shown when you have more than ten devices) finds a device or a person in the browser; what
  you type is never sent to the server. Escape clears it. It searches only the devices listed: the
  list is cut at 200, and the page says when it is. It reads at most 10 people per device, so a
  person beyond the tenth on a very shared device is not found by name.

## New and shared

These are flags, not verdicts.

- **New**: first seen in the last 7 days. It is only said once Wardarr has been recording for 14
  days; on a fresh install every device is new, which means nothing. "Recording since" is the oldest device Wardarr still holds, so a device whose
  older history was pruned can look new.
- **Shared** ("3 people"): more than one person played on the device. An account that is not linked
  to a person counts as one of its own. A family television is
  normal. Wardarr draws no conclusion from it and keeps no score, rule or violation for it.

## A device's page

Choose a device to see:

- **What it plays**: the container, codecs, resolution and HDR of its plays, and how many plays did
  not report one.
- **Why it converts**: the causes, largest load first, with plays, minutes and weight.
- **What would stop it**: a suggestion for each cause (the biggest first, the rest on request) with
  how sure it is: _backed by this device's own plays_ (it has played that format directly in this
  time), _the usual remedy, not shown by the data_, or _nothing to suggest_. Where a fix removes
  the cause and the device's own plays back it, the page says how much of the converted time it
  would end, "up to X %". That counts only plays with no other conversion (a play that also burns
  subtitles or is tone mapped stays converted), so it can be less than the cause's size. For a fix
  the data does not back, such as text subtitles, or one that only points at a setting to check,
  it names no share and only says how big the cause is. A fix "backed by this device's own plays"
  means the device has played that codec directly, which does not prove the resolution or bit rate.
- **Its days**: stream time per day, direct, repackaged and converted, with the day it peaked.
  Point at the chart or use the arrow keys; Home and End jump, Page Up and Page Down move a week.
  A day without a record is a gap, not zero.
- **Who uses it**: the people who played on it, each linking to their page in People, and how many
  addresses its plays came from. When addresses are not kept, or only as network ranges, it says so.
- **Titles it converts most.**

The longer explanation of each cause is on [Converted streams](converted-streams.md).

## What the page does not do

It does not decide that anyone shares an account or misuses a device, and it does not score people.
It does not measure your server's processor. And it can only judge what the media server tells
Wardarr: a play whose format or delivery was not reported is shown as unknown.

## Privacy and cost

Device names, who used a device and counts of addresses are only sent to administrators, and only to
this page. Player addresses and the media server's own device identifiers are never sent. The
list is limited to 200 devices (the rest are counted). All and Converted keep the 200 with the
most load; New is sorted by first seen and Shared by people. It is cached in the browser for a
minute. It reads the plays Wardarr already keeps (365 days by default) and
adds no data of its own.
