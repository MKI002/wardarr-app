# 0013: Calendar joins Discover, Tdarr joins Quality

Status: accepted

## What changes

- **Calendar becomes a page of Discover.** "What comes next" is the last step of "what can I
  ask for", and a place with one page was a poor use of a sidebar slot. The place Calendar is gone;
  the address `/calendar` stays.
- **Transcoding (Tdarr) becomes a page of Quality.** Tdarr turns files into better ones, which is
  a quality question, not a capacity one. Its name stays "Transcoding", as in the naming table of
  the design guide. The address `/tdarr` stays, and the command palette still finds the page
  by "library", "bibliothek" and the old names.
  The placement is a judgment call: the page's headline is space saved, which also speaks to
  "is there room?", and it is read-only. It sits in Quality because its fix (a better file) and
  its follow-ups (Converted streams, profiles) live there.
- **A place that shows one page is named after that page.** Discover without Seerr is only the
  Calendar; calling it "Discover" would hide the page. The same rule applies to every place. A
  place whose only page has the place's own name keeps it. The phone bar ranks places by the
  place itself, so a renamed place keeps its rank.
- The phone bar's priority list becomes Home, Library, Discover, Downloads, Quality: a stuck
  download is checked on the go, scores and profiles at a desk.

## Why now

The next work (live sessions, who watches from where, devices, sharing signals, rules) needs room
in the sidebar. Moving these two pages first keeps six places and makes that room without
shrinking anything people use daily. Where the new pages go is in
[0014](0014-watching-and-people.md).

## Not changed

No page changed its content. Old addresses all work, so bookmarks and calendar links keep working.
