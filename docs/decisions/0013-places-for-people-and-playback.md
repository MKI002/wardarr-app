# 0013: Places for people and playback

Status: accepted

Wardarr is growing a layer about who watches, how it reaches them and whether accounts are used
as intended: live sessions, a map of where streams come from, bandwidth, devices, identities
across servers, sharing signals, standing, rules and an import of older history. Before any of it
gets a page, this record fixes where it lives, so the sidebar does not grow one entry per idea.

## Two questions that are not Library's

Library answers "what do I have, and is there room?". It is about content and capacity. Most of
the new work is about people and their behaviour, and that splits into two questions that people
open Wardarr with on different days:

- **Watching**: who is watching what right now, and how does it reach them? Live sessions, the
  map of where they come from, bandwidth and delivery, and the history of every play.
- **People**: who are our viewers, and can we trust them? Identities across servers, their
  devices, their standing, and the signals and evidence when something looks wrong.

Folding both into Library would make Library answer three questions. Folding Watching into People
would mix "the stream in the living room stutters" with "this account is shared". Each gets a
place.

## The places, where this is heading

| Place     | Question                                             | Pages                                                           |
| --------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| Home      | Is everything fine, and what do I need to do?        | Overview, Issues, Rules, Service map                            |
| Discover  | What can I ask for, and when does it arrive?         | Browse, Requests, Calendar                                      |
| Watching  | Who is watching what, and how does it reach them?    | Now, Map, Delivery, History                                     |
| People    | Who are our viewers, and can we trust them?          | People, Devices, Signals                                        |
| Library   | What do I have, what gets watched, what is worth it? | Catalog, Statistics, Listening, Storage                         |
| Quality   | How good are my files, and what does Wardarr do?     | File scores, Auto search, Profile sync, Transcodes, Transcoding |
| Downloads | What is stuck, and what was kept out?                | Stuck downloads, Blocked files                                  |
| Indexers  | Which indexers are worth it?                         | Status, Compare, Priorities                                     |

Settings gains Privacy (what is kept and for how long, addresses, the location database) and API
keys. Pages arrive with the work that fills them; no place is shown empty.

## What moves

- **Calendar joins Discover.** "What comes next" is the last step of "what can I ask for". The
  place Calendar goes away, which keeps the sidebar at eight places with the two new ones.
  The address `/calendar` stays.
- **Transcoding (Tdarr) joins Quality.** Tdarr converts files into better ones; that is a quality
  question, not a capacity one. It will sit beside the media servers' own transcodes, whose fix is
  usually a profile in the same place.
- **Recent plays leave Library for Watching → History**, where each play opens with its full
  detail. Library keeps what was watched by title; the ranking by person moves to People.
- **Pause while streaming becomes part of Delivery.** Bandwidth headroom and "make room by holding
  downloads back" are one idea. `/stream-pause` will lead there.

## One home per thing, links between them

A device that keeps forcing transcodes lives in People → Devices; the files whose formats cause
transcodes live in Quality → Transcodes. Each links to the other. Rules sit in Home next to
Issues, because a rule that watches people and an issue about a service are the same idea:
something needs attention. Notification channels stay in Settings, as plumbing.

## Who sees what

People is admin only, and so are Map and Delivery. Now and History show a normal user their own
plays and nothing else. Library's statistics stay shared, without names.

## Phones

The bottom bar keeps four places: Home, Watching, Library, Discover; the rest are in Menu. The
command palette learns the words people will try ("sessions", "streams", "users", "sharing",
"bandwidth", "duplicates"), in both languages, including the old names of moved pages.
